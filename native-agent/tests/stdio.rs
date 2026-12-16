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

fn workspace() -> std::path::PathBuf {
    let home = std::env::temp_dir().join(format!(
        "agentic3d-native-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&home).unwrap();
    home
}
#[test]
fn lamp_without_node() {
    let home = workspace();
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

#[test]
fn revisions_without_node() {
    let home = workspace();
    let cli = |cmd: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[cmd, &args.to_string()], "")).unwrap()
    };
    let mcp = |name: &str, args: Value| {
        let line = json!({"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":name,"arguments":args}});
        let response: Value = serde_json::from_str(&run(&home, &[], &line.to_string())).unwrap();
        response["result"].clone()
    };
    let first = cli("inspect", json!({}));
    assert_eq!(first["revision"], 1);
    let change = json!({"base":1,"label":" change color ","changes":{"materials":{"shell":{"color":"#123456"}}},"select":["/materials/shell/color","/parts/unknown"]});
    let result = mcp("edit", change.clone());
    let edited: Value =
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        edited,
        json!({"revision":2,"fields":{"/materials/shell/color":{"value":"#123456"},"/parts/unknown":{"missing":true}}})
    );
    assert!(mcp("edit", change)["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("conflict"));
    for args in [
        json!({"changes":{"parts":{"foot":{"parent":"foot"}}}}),
        json!({"changes":{"materials":{"shell":{"roughness":-1}}}}),
        json!({"changes":{"parts":{"stem":{"material":"missing"}}}}),
        json!({"changes":{"name":"Oops"},"select":["~invalid"]}),
        json!({"changes":{"generator":"assembly"}}),
        json!({"changes":{},"extra":true}),
    ] {
        let mut a = args;
        a["base"] = json!(2);
        a["label"] = json!("invalid");
        assert_eq!(mcp("edit", a)["isError"], true);
    }
    let saved = cli("export_glb", json!({"revision":1}));
    let changed = cli("export_glb", json!({}));
    assert_eq!(changed["revision"], 2);
    assert_ne!(
        fs::read(saved["asset"].as_str().unwrap()).unwrap(),
        fs::read(changed["asset"].as_str().unwrap()).unwrap()
    );
    let restored = cli("restore", json!({"base":2,"revision":1,"label":"restore"}));
    assert_eq!(restored["scene"], first["scene"]);
    let rows = cli("history", json!({"limit":2}));
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["revision"], 3);
    assert_eq!(rows[1]["label"], "change color");
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn competing_edits_are_atomic() {
    let home = workspace();
    run(&home, &["inspect"], "");
    let children: Vec<_> = (0..4)
        .map(|n| {
            Command::new(env!("CARGO_BIN_EXE_agentic3d"))
                .env("AGENTIC3D_HOME", &home)
                .env("PATH", "")
                .args([
                    "edit",
                    &json!({"base":1,"label":"race","changes":{"exposure":n}}).to_string(),
                ])
                .stderr(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap()
        })
        .collect();
    let mut wins = 0;
    for child in children {
        let out = child.wait_with_output().unwrap();
        if out.status.success() {
            wins += 1
        } else {
            assert!(String::from_utf8_lossy(&out.stderr).contains("conflict"))
        }
    }
    assert_eq!(wins, 1);
    fs::remove_dir_all(home).unwrap();
}
