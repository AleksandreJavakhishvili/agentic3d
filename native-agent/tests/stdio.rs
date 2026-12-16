use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

const SCENE: &str = include_str!("../../examples/assembly.json");

fn run(home: &Path, args: &[&str], input: &str) -> String {
    let mut child = Command::new(env!("CARGO_BIN_EXE_agentic3d"))
        .args(args)
        .env("PATH", "")
        .env("AGENTIC3D_HOME", home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    String::from_utf8(output.stdout).unwrap()
}

#[test]
fn lamp_without_node() {
    let home = std::env::temp_dir().join(format!(
        "agentic3d-native-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&home).unwrap();
    let cli: Value = serde_json::from_str(&run(&home, &["compile_glb"], SCENE)).unwrap();
    assert_eq!(cli["instances"], 5);
    let request = |id, source: &str| json!({"jsonrpc":"2.0","method":"tools/call","id":id,"params":{"name":"compile_glb","arguments":{"shot":false,"source":source}}});
    let lines = format!("{}\n{}\n", request(1, "{}"), request(2, SCENE));
    let response = run(&home, &[], &lines);
    let replies: Vec<Value> = response
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(replies.len(), 2);
    assert_eq!(replies[0]["result"]["isError"], true);
    assert_eq!(replies[1]["id"], 2);
    let mcp: Value =
        serde_json::from_str(replies[1]["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_ne!(cli["asset"], mcp["asset"]);
    let bytes = |v: &Value| fs::read(v["asset"].as_str().unwrap()).unwrap();
    let data = bytes(&cli);
    assert_eq!(&data[..4], b"glTF");
    assert_eq!(cli["bytes"], data.len());
    assert_eq!(data, bytes(&mcp));
    assert_eq!(fs::read_dir(home.join("exports")).unwrap().count(), 2);
    fs::remove_dir_all(home).unwrap();
}
