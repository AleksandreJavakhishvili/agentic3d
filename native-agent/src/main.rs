mod catalog;
use catalog::Catalog;
mod display;
use base64::{engine::general_purpose::STANDARD, Engine};
mod project;
mod scene;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::{self, BufRead, IsTerminal, Read, Write},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

const ANIMATION_HINT: &str = "Replace changes.animation with {duration:seconds,loop:false,tracks:[{target:'parts.ID.position',keys:[{time:0,value:[x,y,z]},...]}]}. Use parts.ID.rotation for degrees. Linear by default.";
const MAX_SOURCE: usize = 32_000_000;
fn compile(
    source: &str,
    motion: Option<scene::glb::Motion>,
    product: Option<&Value>,
) -> Result<Value, String> {
    if source.len() > MAX_SOURCE {
        return Err("Scene exceeds 32 MB".into());
    }
    let scene::glb::Export {
        bytes,
        instances,
        meshes,
        product,
    } = scene::glb::export(source, motion, product)?;
    let review = product.as_ref().is_some_and(|p| p["review"] == true);
    let asset = save(&bytes, review).map_err(|e| format!("Cannot write GLB: {e}"))?;
    let mut receipt =
        json!({"asset":asset,"bytes":bytes.len(),"instances":instances,"meshes":meshes});
    if review {
        receipt["review"] = json!(asset.with_file_name(scene::glb::review::FILE));
    }
    if let Some(info) = product {
        receipt["product"] = info;
    }
    Ok(receipt)
}
fn home() -> io::Result<PathBuf> {
    let home = env::var_os("AGENTIC3D_HOME")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| ".local".into());
    Ok(env::current_dir()?.join(home))
}
fn save(bytes: &[u8], review: bool) -> io::Result<PathBuf> {
    let dir = output_dir("exports", "compile")?;
    let asset = dir.join("model.glb");
    let publish = || -> io::Result<()> {
        fs::write(&asset, bytes)?;
        if review {
            scene::glb::review::write(&dir.join(scene::glb::review::FILE), bytes)?;
        }
        Ok(())
    };
    if let Err(e) = publish() {
        let _ = fs::remove_dir_all(dir);
        return Err(e);
    }
    Ok(asset)
}
fn output_dir(folder: &str, prefix: &str) -> io::Result<PathBuf> {
    let root = home()?.join(folder);
    fs::create_dir_all(&root)?;
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    for n in 0..100 {
        let dir = root.join(format!("{prefix}-{}-{time}-{n}", std::process::id()));
        match fs::create_dir(&dir) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            r => r?,
        }
        return Ok(dir);
    }
    Err(io::ErrorKind::AlreadyExists.into())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Args {
    source: String,
    shot: bool,
    product: Option<Value>,
}
fn web_player_enabled() -> bool {
    cfg!(feature = "web-export")
        && env::var_os("AGENTIC3D_WEB_PLAYER").is_some_and(|p| !p.is_empty())
}

fn tools() -> Vec<Value> {
    let rev = json!({"type":"integer","minimum":1,"maximum":9007199254740991_i64});
    let select = json!({"type":"array","maxItems":32,"items":{"type":"string","maxLength":240,"pattern":"^(?:/(?:[^~/]|~[01])*)+$"},"description":"Scene JSON pointers. Use [] for metadata only."});
    let mut tools = Vec::new();
    let mut add = |name: &str, description: &str, properties: Value, required: &[&str]| {
        let mut schema = json!({"type":"object","properties":properties,"required":required,"additionalProperties":false});
        if matches!(name, "replay_game" | "export_game" | "time_action") {
            schema["oneOf"] = json!([{"required":["revision"]},{"required":["scene"]}]);
        }
        if name == "sample" {
            schema["oneOf"] = json!([{"required":["time"]},{"required":["replay"]}]);
        }
        tools.push(json!({"name":name,"description":description,"inputSchema":schema}));
    };
    add("compile_glb","Export inline static v1 scene JSON (box, cylinder, cone, sphere, indexed mesh) without camera or history.",json!({"source":{"type":"string","maxLength":MAX_SOURCE},"product":scene::glb::product::schema(),"shot":{"type":"boolean","const":false}}),&["source","shot"]);
    add(
        "generators",
        "List available procedural generators and parameter limits.",
        json!({}),
        &[],
    );
    add(
        "inspect",
        "Read a revision. compareTo summarizes changes from an earlier revision without returning the full scene. Combine find (part/material/instance name, prefab, asset, shape kind or color) with select. Up to 12 hits plus finishes, part counts and up to 32 shape controls for changes.set.",
        json!({"revision":rev,"compareTo":rev,"select":select,"find":{"type":"string","minLength":1,"maxLength":80},"offset":{"type":"integer","minimum":0}}),
        &[],
    );
    add(
        "history",
        "List revisions newest first. verifiedWin marks saved controls. winsOnly filters before limit.",
        json!({"winsOnly":{"type":"boolean"},"limit":{"type":"integer","minimum":1,"maximum":500,"default":30}}),
        &[],
    );

    let assets = json!({"type":"object","description":"Named indexed meshes. Supply the complete asset with flat XYZ positions, triangle indices and optional normals."});
    add("audit_meshes","Check indexed assets for boundary edges, winding conflicts and opposing normals. Optional asset replacements are temporary.",json!({
        "revision":rev,"asset":{"type":"string"},"offset":{"type":"integer","minimum":0},
        "limit":{"type":"integer","minimum":1,"maximum":64,"default":16},
        "changes":{"type":"object","properties":{"assets":assets},"additionalProperties":false}
    }),&[]);
    let label = json!({"type":"string","minLength":1,"maxLength":120});
    add("import_obj","Commit inline OBJ triangles or planar convex polygons to a named mesh asset. Place it with edit.",json!({
        "base":rev,"label":label,"name":{"type":"string","pattern":"^[A-Za-z][A-Za-z0-9_-]{0,63}$"},
        "text":{"type":"string","minLength":1,"maxLength":8000000}
    }),&["base","label","name","text"]);
    let set = json!({"type":"object","minProperties":1,"maxProperties":32,
        "propertyNames":select["items"],"additionalProperties":{"type":"number"},
        "description":"Existing numeric fields by scene JSON pointer, applied last. Example: {\"/camera/eye/2\":12}."});
    let changes = json!({"type":"object","properties":{"set":set,"assets":assets,"game":{"type":["object","null"]},"prefabs":{"type":"object"},"instances":{"type":"object"},"physics":{"type":["object","null"]},"animation":{"type":["object","null"],"description":ANIMATION_HINT},"parameters":{"type":"object"},"shapes":{"type":"object"},"parts":{"type":"object"},"lights":{"type":"object"},"materials":{"type":"object"},"camera":{"type":"object"},"environment":{"type":"object"},"name":{"type":"string"},"exposure":{"type":"number"}},"additionalProperties":false});
    let axis = json!({"type":"number","minimum":-1,"maximum":1});
    let inputs = json!({"type":"array","minItems":1,"maxItems":10000,"description":"1..10000 ticks total","items":{"type":"object","properties":{"ticks":{"type":"integer","minimum":1,"maximum":600},"x":axis,"y":axis,"action":{"type":"boolean"}},"required":["ticks","x","y"],"additionalProperties":false}});
    let replay = json!({"type":"object","description":"Freeze a sandbox at tick (default end). Exclusive with time, freeze and motion.","properties":{"inputs":inputs,"tick":{"type":"integer","minimum":0,"maximum":10000}},"required":["inputs"],"additionalProperties":false});
    let tick = json!({"type":"integer","minimum":1,"maximum":10000});
    let mut timing = json!({"from":tick,"through":tick,"hold":tick,"press":tick,
    "substeps":{"type":"array","maxItems":8,"items":{"type":"integer","minimum":1,"maximum":8}},
    "backends":{"type":"array","maxItems":2,"items":{"const":"native"}},
    "payloads":{"type":"array","maxItems":8,"items":{"type":"object","additionalProperties":{"type":"number","exclusiveMinimum":0}}}});
    let retime = json!({"oneOf":[{"type":"string","enum":["nearest","turn"],"description":"Smallest winning shift of one action press (nearest) or one direction change (turn). Preserve the other track."},{"type":"object","description":"Search winningInputs for a winning action timing. One-based press and tick range. Hold defaults to one tick.","properties":timing,"required":["from","through"],"additionalProperties":false}]});
    let saved_inputs = json!({"oneOf":[inputs,{"const":"base","description":"Use the specified revision's verified winning inputs. Requires revision."}]});
    timing.as_object_mut().unwrap().extend(json!({"scene":{"type":"object"},"revision":rev,"changes":changes,"inputs":saved_inputs,"rule":{"type":"integer","minimum":0,"maximum":255}}).as_object().unwrap().clone());
    add("time_action","Find a winning press tick or target a fired rule across native substeps and payloads. Replace a one-based press or insert one when absent. Returns the midpoint replay of the widest common interval.",
        timing,&["inputs","from","through"]);
    add("replay_game","Play a native sandbox from exactly one inline scene or saved revision. Optional changes are temporary. Returns outcome, centers and last 128 events. Supply trace to return sampled object matrices, rule counts and a paged timeline instead. Stops after the matching tick.",
      json!({"scene":{"type":"object"},"revision":rev,"changes":changes,"trace":scene::physics::replay::trace::schema(),"inputs":saved_inputs}),&["inputs"]);
    #[cfg(feature = "web-export")]
    if web_player_enabled() {
        add("export_game","Write offline HTML and a PNG preview from one scene or revision. Optional changes are temporary. Supply winningInputs to require a native win, preview it and include scene.json and replay.json.",
          json!({"scene":{"type":"object"},"revision":rev,"changes":changes,"winningInputs":saved_inputs,"retime":retime,"inline":{"type":"boolean","default":true}}),&[]);
    }
    let control = json!({"type":"object","description":"Directional control for one dynamic body. Input ticks must sum to steps.","properties":{
        "target":{"type":"string"},"speed":{"type":"number","exclusiveMinimum":0,"maximum":10000},"response":{"type":"number","exclusiveMinimum":0,"maximum":60,"default":10},
        "inputs":{"type":"array","minItems":1,"maxItems":10000,"items":{"type":"object","properties":{"ticks":{"type":"integer","minimum":1,"maximum":600},"x":axis,"y":axis,"action":{"const":false}},"required":["ticks","x","y"],"additionalProperties":false}}
    },"required":["target","speed","inputs"],"additionalProperties":false});
    add("simulate","Step a saved native rigid scene (spheres, boxes and cylinders with CCD, scheduled forces, impulses and rotation locks). Returns poses, velocities, contacts, solver counters and a final render patch when within scene bounds. Read only.",
        json!({"revision":rev,"changes":changes,"control":control,"stop":scene::physics::walking_stop_schema(),"impactLog":scene::physics::impact::schema(),"steps":{"type":"integer","minimum":1,"maximum":10000},"stride":{"type":"integer","minimum":1,"maximum":10000,"description":"Sample every N ticks. Defaults to the last tick. Initial and final frames always included."}}),&["steps"]);
    let seconds = json!({"type":"number","minimum":0,"description":"Playback seconds"});
    add(
        "surface_contact",
        "Classify triangle surfaces of two distinct named objects as crossing, coplanar, touch or separate. No containment test. Optional temporary changes and pose.",
        json!({"first":{"type":"string","minLength":1},"second":{"type":"string","minLength":1},"revision":rev,"changes":changes,"time":seconds,"replay":replay}),
        &["first","second"],
    );
    add(
        "sample",
        "Read an animated pose. Freeze removes animation. Use select for revision and fields only.",
        json!({"revision":rev,"changes":changes,"time":seconds,"replay":replay,"select":select,"freeze":{"type":"boolean"}}),
        &[],
    );
    add(
        "export_cad",
        "Export closed parts in mm as faceted STEP or binary STL. Filter by material. Defaults to rest pose.",
        json!({"format":{"enum":["step","stl"]},"material":{"type":"string"},"revision":rev,"changes":changes,"time":seconds,"replay":replay}),
        &["format"],
    );
    add(
        "export_glb",
        "Export GLB without the shot. Use motion.fps for authored tracks, motion.steps for native physics at every substep, or time for a still. Default is the authored rest pose.",
        json!({"revision":rev,"changes":changes,"time":seconds,"replay":replay,"product":scene::glb::product::schema(),"motion":{"type":"object","oneOf":[{"required":["steps"],"not":{"required":["fps"]}},{"not":{"anyOf":[{"required":["steps"]},{"required":["control"]}]}}],"properties":{"control":control,"fps":{"type":"integer","minimum":1,"maximum":240},"steps":{"type":"integer","minimum":1,"maximum":10000}},"additionalProperties":false}}),
        &[],
    );
    let mut render = scene::render::schema(&rev, &changes);
    render["replay"] = replay;
    add("render","Render temporary changes. settingsFrom reuses saved options. bundle writes editable scene, PNG, GLB and manifest. MCP inline defaults on except for bundles.",render,&[]);
    add(
        "renders",
        "List saved PNGs and metrics for a revision, optionally including exact scene snapshots. compareTo takes a prior saved still revision and returns a magnified before/after crop of the strongest pixel changes.",
        json!({"revision":rev,"compareTo":rev,"layout":{"enum":["detail","full","both"],"description":"With compareTo, show the strongest change, both full views, or full views above the detail."},"detailSamples":{"type":"integer","minimum":1,"maximum":128,"description":"Retrace the comparison crop at 4x linear resolution with CPU split sampling and guided denoising."},"inline":{"type":"boolean"},"includeScene":{"type":"boolean","default":false}}),
        &[],
    );
    for (name, description, field, schema) in [
        (
            "edit",
            "Merge fields. changes.set updates existing numbers by JSON pointer last. Omit kind to patch an existing shape. To copy a finish and change only one part, use changes.parts.ID.material={copyAs:newName,color:hex}. For a local procedural shape use changes.parts.ID.asset={copyAs:newName,...overrides}. Rejects existing names. verifiedCopies confirms only listed links and copies changed. Replace game, animation, physics or named prefabs whole. Null deletes a part or instance.",
            "changes",
            changes,
        ),
        (
            "replace",
            &format!("Commit a complete scene or select a preview. {}", scene::render::PICK_HINT),
            "scene",
            json!({"type":"object"}),
        ),
        (
            "restore",
            "Restore a revision. only copies listed paths into base. keep preserves listed base paths over the restored revision. Choose one or omit both to restore everything.",
            "revision",
            rev.clone(),
        ),
    ] {
        let mut fields=json!({"base":rev,"label":label,"select":select,(field):schema,"deliver":scene::render::delivery_schema(&inputs, &retime, &rev, name=="replace")});
        fields["contacts"]=scene::contact::schema();
        if name=="restore"{
            for key in ["only","keep"]{
                let mut paths=select.clone();
                paths["minItems"]=json!(1);
                paths["uniqueItems"]=json!(true);
                paths["description"]=json!("Disjoint scene JSON pointers. Source fields must exist.");
                fields[key]=paths;
            }
        }
        add(name,description,fields,&["base","label",field]);
    }
    if env::var_os("AGENTIC3D_LIBRARY").is_some() {
        for tool in &mut tools {
            if tool["name"] == "inspect" {
                tool["inputSchema"]["properties"]["library"] =
                    json!({"type":["boolean","string"],"oneOf":[{"const":true},{"type":"string"}]});
                tool["description"]=json!(format!("{} library:true lists IDs by offset. Pass library:ID instead of revision for source and sha256.",tool["description"].as_str().unwrap()));
            } else if tool["name"] == "replace" {
                tool["description"] = json!(format!(
                    "{} Or scene:{{library:ID,sha256?,changes?}} from inspect.",
                    tool["description"].as_str().unwrap()
                ));
            }
        }
    }
    tools
}

fn call(params: &Value, available: &[Value]) -> Result<Value, String> {
    let name = params["name"].as_str().ok_or("Expected tool name")?;
    let empty = json!({});
    let args = params.get("arguments").unwrap_or(&empty);
    let tool = available
        .iter()
        .find(|t| t["name"] == name)
        .ok_or("Unknown native tool")?;
    if name == "compile_glb" {
        let args = Args::deserialize(args).map_err(|e| e.to_string())?;
        if args.shot {
            return Err("Native export requires shot:false".into());
        }
        return compile(&args.source, None, args.product.as_ref());
    }
    let schema = &tool["inputSchema"];
    for key in args.as_object().ok_or("Expected arguments object")?.keys() {
        if schema["properties"].get(key).is_none() {
            return Err(format!("Unknown {name} argument {key}"));
        }
    }
    for field in schema["required"].as_array().unwrap() {
        let key = field.as_str().unwrap();
        if args.get(key).is_none() {
            return Err(format!("Missing {key}"));
        }
    }
    if name == "describe" {
        return catalog::describe(args, available);
    }
    if name == "generators" {
        return Ok(scene::describe_generators());
    }
    project::run(name, args).map_err(|e| e.to_string())
}
fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
fn rpc(line: &[u8], catalog: &Catalog) -> Option<Value> {
    let Ok(mut req) = serde_json::from_slice::<Value>(line) else {
        return Some(error(&Value::Null, -32700, "Parse error"));
    };
    if req["jsonrpc"] != "2.0" || !req["method"].is_string() {
        return Some(error(&Value::Null, -32600, "Invalid request"));
    }
    let mut params = req.get_mut("params").map(Value::take).unwrap_or_default();
    let id = req.get("id")?;
    let result = match req["method"].as_str()? {
        "initialize" => {
            let version = params["protocolVersion"]
                .as_str()
                .filter(|v| matches!(*v, "2024-11-05" | "2025-03-26" | "2025-06-18"))
                .unwrap_or("2025-11-25");
            json!({"protocolVersion":version,"capabilities":{"tools":{}},"serverInfo":{"name":"agentic3d-native","version":env!("CARGO_PKG_VERSION")}})
        }
        "ping" => json!({}),
        "tools/list" => catalog.listing(),
        "tools/call" => match catalog
            .resolve(&mut params)
            .and_then(|_| call(&params, &catalog.available))
        {
            Ok(v) => {
                let mut content = vec![json!({"type":"text","text":v.to_string()})];
                if (params["name"] == "render"
                    || params["name"] == "renders"
                    || params["name"] == "export_game")
                    && params["arguments"]["inline"] != false
                {
                    if let Some(path) = v["png"].as_str() {
                        if fs::metadata(path).is_ok_and(|m| m.len() < 3_000_000) {
                            if let Ok(bytes) = fs::read(path) {
                                content.push(json!({"type":"image","mimeType":"image/png","data":STANDARD.encode(bytes)}));
                            }
                        }
                    }
                }
                json!({"content":content})
            }
            Err(e) => json!({"isError":true,"content":[{"type":"text","text":e}]}),
        },
        _ => return Some(error(id, -32601, "Method not found")),
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}
fn serve(available: &Catalog) -> io::Result<()> {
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
        if let Some(reply) = rpc(&line, available) {
            writeln!(out, "{reply}")?;
            out.flush()?;
        }
    }
}
fn read_input(limit: usize) -> Result<String, String> {
    let mut data = String::new();
    io::stdin()
        .take(limit as u64 + 1)
        .read_to_string(&mut data)
        .map_err(|e| e.to_string())?;
    if data.len() > limit {
        return Err("Input too large".into());
    }
    Ok(data)
}

fn main() -> Result<(), String> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    match args.as_slice() {
        #[cfg(feature = "desktop")]
        [cmd, rest @ ..] if cmd == "package_web" => scene::physics::replay::desktop::package(rest),
        #[cfg(feature = "desktop")]
        [cmd, rest @ ..] if cmd == "play" => scene::physics::replay::desktop::launch(rest),
        #[cfg(feature = "desktop")]
        [] if scene::physics::replay::desktop::bundled().is_some() => {
            scene::physics::replay::desktop::launch(&[])
        }
        [cmd, names @ ..] if cmd == "mcp" => {
            serve(&Catalog::new(names)?).map_err(|e| e.to_string())
        }
        [] => serve(&Catalog::new(&[])?).map_err(|e| e.to_string()),
        [cmd] if cmd == "compile_glb" => {
            let source = read_input(MAX_SOURCE)?;
            println!("{}", compile(&source, None, None)?);
            Ok(())
        }
        [cmd, language] if cmd == "init" && language == "python" => {
            print!("{}", include_str!("author.py"));
            Ok(())
        }
        [cmd, names @ ..] if cmd == "help" => {
            println!("{}", Catalog::new(names)?.cli_help());
            Ok(())
        }
        [cmd] | [cmd, _] => {
            let available = if cmd == "describe" {
                Catalog::new(&["--compact".into()])?.available
            } else {
                tools()
            };
            // Only infer a pipe when an empty call cannot succeed. Commands
            // such as inspect must still return immediately with inherited stdin.
            let requires_args = available.iter().any(|op| {
                let schema = &op["inputSchema"];
                op["name"] == cmd.as_str()
                    && (schema["required"]
                        .as_array()
                        .is_some_and(|keys| !keys.is_empty())
                        || schema.get("oneOf").is_some())
            });
            let limit = 2 * MAX_SOURCE + 4096;
            let input = match args.get(1).map(String::as_str) {
                Some("-") => read_input(limit)?,
                Some(raw) => raw.to_owned(),
                None if requires_args && !io::stdin().is_terminal() => {
                    let data = read_input(limit)?;
                    if data.trim().is_empty() {
                        "{}".to_owned()
                    } else {
                        data
                    }
                }
                None => "{}".to_owned(),
            };
            let args = serde_json::from_str::<Value>(&input).map_err(|e| e.to_string())?;
            println!(
                "{}",
                call(&json!({"name":cmd,"arguments":args}), &available)?
            );
            Ok(())
        }
        _ => Err("Use agentic3d help or agentic3d TOOL '[JSON object]'".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_catalog() {
        assert!(Catalog::new(&["typo".into()]).is_err());
        let available = Catalog::new(&["inspect".into(), "inspect".into()]).unwrap();
        let listed = rpc(
            br#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#,
            &available,
        )
        .unwrap();
        assert_eq!(listed["result"]["tools"].as_array().unwrap().len(), 1);
        assert_eq!(listed["result"]["tools"][0]["name"], "inspect");
        for name in ["compile_glb", "edit"] {
            assert_eq!(
                call(&json!({"name":name}), &available.available).unwrap_err(),
                "Unknown native tool"
            );
        }
    }

    #[test]
    fn protocol() {
        let all = Catalog::new(&[]).unwrap();
        let rpc = |line: &[u8]| rpc(line, &all);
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
