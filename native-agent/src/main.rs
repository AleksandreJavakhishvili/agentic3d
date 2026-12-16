mod glb;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, BufRead, Read, Write},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_SOURCE: usize = 32_000_000;
fn compile(source: &str) -> Result<Value, String> {
    if source.len() > MAX_SOURCE {
        return Err("Scene exceeds 32 MB".into());
    }
    let (bytes, instances, meshes) = glb::compile(source)?;
    let asset = save(&bytes).map_err(|e| format!("Cannot write GLB: {e}"))?;
    Ok(json!({"asset":asset,"bytes":bytes.len(),"instances":instances,"meshes":meshes}))
}
fn save(bytes: &[u8]) -> io::Result<PathBuf> {
    let home = env::var_os("AGENTIC3D_HOME")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| ".local".into());
    let root = env::current_dir()?.join(home).join("exports");
    fs::create_dir_all(&root)?;
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    for n in 0..100 {
        let dir = root.join(format!("compile-{}-{time}-{n}", std::process::id()));
        match fs::create_dir(&dir) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            r => r?,
        }
        let asset = dir.join("model.glb");
        if let Err(e) = fs::write(&asset, bytes) {
            let _ = fs::remove_file(&asset);
            let _ = fs::remove_dir(dir);
            return Err(e);
        }
        return Ok(asset);
    }
    Err(io::ErrorKind::AlreadyExists.into())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Args {
    source: String,
    shot: bool,
}
fn call(params: &Value) -> Result<Value, String> {
    if params["name"] != "compile_glb" {
        return Err("Unknown native tool".into());
    }
    let args = Args::deserialize(&params["arguments"]).map_err(|e| e.to_string())?;
    if args.shot {
        return Err("Native export requires shot:false".into());
    }
    compile(&args.source)
}
fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
fn rpc(line: &[u8]) -> Option<Value> {
    let Ok(req) = serde_json::from_slice::<Value>(line) else {
        return Some(error(&Value::Null, -32700, "Parse error"));
    };
    if req["jsonrpc"] != "2.0" || !req["method"].is_string() {
        return Some(error(&Value::Null, -32600, "Invalid request"));
    }
    let id = req.get("id")?;
    let params = &req["params"];
    let result = match req["method"].as_str()? {
        "initialize" => {
            let version = params["protocolVersion"]
                .as_str()
                .filter(|v| matches!(*v, "2024-11-05" | "2025-03-26" | "2025-06-18"))
                .unwrap_or("2025-11-25");
            json!({"protocolVersion":version,"capabilities":{"tools":{}},"serverInfo":{"name":"agentic3d-native","version":env!("CARGO_PKG_VERSION")}})
        }
        "ping" => json!({}),
        "tools/list" => {
            json!({"tools":[{"name":"compile_glb","description":"Export a static v1 assembly of boxes, cylinders, cones and spheres as a GLB, without camera or history. Supply inline scene JSON and shot=false.","inputSchema":{"type":"object","properties":{"source":{"type":"string","maxLength":MAX_SOURCE},"shot":{"type":"boolean","const":false}},"required":["source","shot"],"additionalProperties":false}}]})
        }
        "tools/call" => match call(params) {
            Ok(v) => json!({"content":[{"type":"text","text":v.to_string()}]}),
            Err(e) => json!({"isError":true,"content":[{"type":"text","text":e}]}),
        },
        _ => return Some(error(id, -32601, "Method not found")),
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}
fn serve() -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = input
            .by_ref()
            .take(2 * MAX_SOURCE as u64 + 4096)
            .read_until(b'\n', &mut line)?;
        if n == 0 {
            return Ok(());
        }
        if n >= 2 * MAX_SOURCE + 4096 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        if let Some(reply) = rpc(&line) {
            writeln!(out, "{reply}")?;
            out.flush()?;
        }
    }
}
fn main() -> Result<(), String> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    match args.as_slice() {
        [] => serve().map_err(|e| e.to_string()),
        [cmd] if cmd == "compile_glb" => {
            let mut source = String::new();
            io::stdin()
                .take(MAX_SOURCE as u64 + 1)
                .read_to_string(&mut source)
                .map_err(|e| e.to_string())?;
            println!("{}", compile(&source)?);
            Ok(())
        }
        _ => Err("Use agentic3d for MCP stdio or agentic3d compile_glb < scene.json".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protocol() {
        assert!(rpc(br#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#).is_none());
        assert_eq!(rpc(b"oops").unwrap()["error"]["code"], -32700);
        assert_eq!(
            rpc(br#"{"jsonrpc":"2.0","id":5,"method":"tools/list"}"#).unwrap()["result"]["tools"]
                [0]["name"],
            "compile_glb"
        );
        assert_eq!(rpc(br#"{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"compile_glb","arguments":{"source":"{}","shot":true}}}"#).unwrap()["result"]["isError"],true);
    }
}
