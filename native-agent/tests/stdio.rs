use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

const SCENE: &str = include_str!("../../examples/assembly.json");

fn run(home: &Path, args: &[&str], input: &str) -> String {
    run_with_library(home, args, input, None)
}

fn run_with_library(home: &Path, args: &[&str], input: &str, library: Option<&Path>) -> String {
    let mut command = Command::new(env!("CARGO_BIN_EXE_agentic3d"));
    command.env_remove("AGENTIC3D_LIBRARY");
    if let Some(path) = library {
        command.env("AGENTIC3D_LIBRARY", path);
    }
    let mut child = command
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
    use std::sync::atomic::{AtomicUsize, Ordering};
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let home = std::env::temp_dir().join(format!(
        "agentic3d-native-{}-{}-{}",
        NEXT.fetch_add(1, Ordering::Relaxed),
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
    for args in [
        json!({"find":" "}),
        json!({"find":"x","select":["invalid"]}),
        json!({"offset":1}),
        json!({"find":"x","offset":-1}),
        json!({"find":"x".repeat(81)}),
    ] {
        assert_eq!(mcp("inspect", args)["isError"], true);
    }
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

#[test]
fn obj_import_preview_and_placement_without_node() {
    let home = workspace();
    let mut input = String::new();
    let mut request = |name: &str, arguments: Value| {
        input.push_str(&json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":arguments}}).to_string());
        input.push('\n');
    };
    let vertices = "v 1 2 3\nv 5 2 3\nv 5 4 3\nv 1 4 3\n";
    let invalid = [
        "f 1 2 1",
        "f 1 3 2 4",
        "f 1 2 5",
        "f 1/ 2 3",
        "v 1 4 5\nf 1 2 3 5",
        "vn 1 0 0\nf 1//1 2 3",
        "v 3 3 3\nf 1 2 5 3 4",
        "call other.obj",
    ];
    for tail in invalid {
        request(
            "import_obj",
            json!({"base":1,"label":"invalid","name":"panel","text":format!("{vertices}{tail}")}),
        );
    }
    request(
        "import_obj",
        json!({"base":1,"label":"Panel","name":"panel","text":format!("{vertices}f -4 -3 -2 -1")}),
    );
    request("audit_meshes", json!({"asset":"panel"}));
    request(
        "edit",
        json!({"base":2,"label":"Place panel","changes":{"parts":{"screen":{"shape":"mesh","asset":"panel","dimensions":[4,2,1],"position":[0,0,0],"material":"shell"}}},"select":[]}),
    );
    request("export_glb", json!({}));
    let replies: Vec<Value> = run(&home, &[], &input)
        .lines()
        .map(|s| serde_json::from_str::<Value>(s).unwrap()["result"].clone())
        .collect();
    for r in &replies[..invalid.len()] {
        assert_eq!(r["isError"], true)
    }
    let result = |i: usize| {
        serde_json::from_str::<Value>(
            replies[invalid.len() + i]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap()
    };
    assert_eq!(
        result(0),
        json!({"name":"panel","triangles":2,"revision":2})
    );
    assert_eq!(result(1)["meshes"][0]["edges"]["boundary"], 4);
    assert_eq!(result(2)["revision"], 3);
    assert_eq!(result(3)["instances"], 6);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn native_render_is_reviewable_without_node() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, &args.to_string()], "")).unwrap()
    };
    let request = |arguments: Value| json!({"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":"render","arguments":arguments}});
    let options = json!({"width":80,"height":64,"samples":4,"sampleSeed":9,"denoise":true,
 "toneMapping":"filmic","sampler":"progressive","changes":{"exposure":-2,"environment":{"yaw":40,"strength":0.8}}});
    let messages = format!(
        "{}\n{}\n{}\n",
        request(json!({"samples":0})),
        request(json!({"backend":"invalid"})),
        request(options.clone())
    );
    let replies: Vec<Value> = run(&home, &[], &messages)
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(replies.len(), 3);
    for r in &replies[..2] {
        assert_eq!(r["result"]["isError"], true)
    }
    let content = &replies[2]["result"]["content"];
    let info: Value = serde_json::from_str(content[0]["text"].as_str().unwrap()).unwrap();
    let bytes = fs::read(info["png"].as_str().unwrap()).unwrap();
    assert_eq!(content[1]["mimeType"], "image/png");
    assert_eq!(
        STANDARD
            .decode(content[1]["data"].as_str().unwrap())
            .unwrap(),
        bytes
    );
    assert_eq!(info["sampling"]["total"], 80 * 64 * 4);
    let gallery = call("renders", json!({"includeScene":true}));
    assert_eq!(gallery.as_array().unwrap().len(), 1);
    assert_eq!(gallery[0]["scene"]["exposure"], -2);
    assert_eq!(gallery[0]["id"], info["renderId"]);
    assert!(call("renders", json!({}))[0].get("scene").is_none());
    let scene = call("inspect", json!({}));
    assert_eq!(scene["revision"], 1);
    assert_eq!(scene["scene"]["exposure"], 0.65);
    let mut guided = options.clone();
    guided["denoise"] = json!("guided");
    let first = call("render", guided.clone());
    assert_eq!(first["denoise"], "guided");
    assert_eq!(first["sampling"], info["sampling"]);
    let filtered = fs::read(first["png"].as_str().unwrap()).unwrap();
    assert_ne!(filtered, bytes);
    let repeat = call("render", guided);
    assert_eq!(filtered, fs::read(repeat["png"].as_str().unwrap()).unwrap());
    let other = call("render", options);
    assert_eq!(fs::read(other["png"].as_str().unwrap()).unwrap(), bytes);
    fs::remove_dir_all(home).unwrap();
}

fn mcp_call(name: &str, arguments: Value) -> Value {
    json!({"method":"tools/call","params":{"name":name,"arguments":arguments}})
}

fn mcp_results(home: &Path, args: &[&str], requests: Vec<Value>) -> Vec<Value> {
    mcp_results_with_library(home, args, requests, None)
}

fn mcp_results_with_library(
    home: &Path,
    args: &[&str],
    mut requests: Vec<Value>,
    library: Option<&Path>,
) -> Vec<Value> {
    let mut input = String::new();
    for (id, request) in requests.iter_mut().enumerate() {
        request["jsonrpc"] = json!("2.0");
        request["id"] = json!(id);
        input.push_str(&request.to_string());
        input.push('\n');
    }
    let results: Vec<_> = run_with_library(home, args, &input, library)
        .lines()
        .enumerate()
        .map(|(id, line)| {
            let mut reply: Value = serde_json::from_str(line).unwrap();
            assert_eq!(reply["id"], id);
            assert!(reply["result"].is_object(), "{reply}");
            reply["result"].take()
        })
        .collect();
    assert_eq!(results.len(), requests.len());
    results
}

fn mcp_payload(result: &Value) -> Value {
    assert_ne!(result["isError"], true, "{result}");
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

fn cove_source() -> String {
    SCENE
        .replace("Orbital lamp", "Cove lamp")
        .replace("#253536", "#364758")
}

fn library_fixture(home: &Path) -> std::path::PathBuf {
    let library = home.join("library");
    fs::create_dir(&library).unwrap();
    fs::write(library.join("Cove.json"), cove_source()).unwrap();
    library
}

fn library_replace(base: u64, scene: Value) -> Value {
    mcp_call(
        "replace",
        json!({"base":base,"label":"Import Cove","scene":scene,"select":[]}),
    )
}

fn reject_library_calls(home: &Path, library: Option<&Path>, mut calls: Vec<Value>) {
    calls.push(mcp_call("inspect", json!({"select":[]})));
    let mut results = mcp_results_with_library(home, &["mcp"], calls.clone(), library);
    let current = mcp_payload(&results.pop().unwrap());
    for (call, result) in calls.iter().zip(results) {
        assert_eq!(result["isError"], true, "{library:?} {call}: {result}");
    }
    assert_eq!(current["revision"], 1);
}

#[test]
fn mcp_library_requires_an_absolute_directory() {
    let home = workspace();
    let library = library_fixture(&home);
    let file = library.join("Cove.json");
    for root in [None, Some(Path::new(".")), Some(file.as_path())] {
        reject_library_calls(
            &home,
            root,
            vec![
                mcp_call("inspect", json!({"library":true})),
                mcp_call("inspect", json!({"library":"Cove","select":["/name"]})),
                library_replace(1, json!({"library":"Cove"})),
            ],
        );
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn mcp_library_rejects_paths_and_mixed_fields() {
    let home = workspace();
    let library = library_fixture(&home);
    fs::write(home.join("Outside.json"), SCENE).unwrap();
    let mut calls = vec![
        mcp_call("inspect", json!({"library":"Cove","revision":1})),
        library_replace(1, json!({"library":"Cove","name":"Inline"})),
        library_replace(1, json!({"library":"Cove","renderId":"preview"})),
        library_replace(
            1,
            json!({"library":"Cove","changes":{"materials":{"shell":{"roughness":-1}}}}),
        ),
    ];
    for name in [
        json!("../Outside"),
        json!(home.join("Outside")),
        json!("./Cove"),
        json!("Cove.json"),
    ] {
        calls.push(mcp_call(
            "inspect",
            json!({"library":name,"select":["/name"]}),
        ));
        calls.push(library_replace(1, json!({"library":name})));
    }
    reject_library_calls(&home, Some(&library), calls);
    fs::remove_dir_all(home).unwrap();
}

#[cfg(unix)]
#[test]
fn mcp_library_rejects_symlinked_projects() {
    let home = workspace();
    let library = library_fixture(&home);
    let outside = home.join("Outside.json");
    fs::write(&outside, SCENE).unwrap();
    std::os::unix::fs::symlink(outside, library.join("Alias.json")).unwrap();
    let listed = mcp_results_with_library(
        &home,
        &["mcp"],
        vec![mcp_call("inspect", json!({"library":true}))],
        Some(&library),
    );
    assert_eq!(mcp_payload(&listed[0])["projects"], json!(["Cove"]));
    reject_library_calls(
        &home,
        Some(&library),
        vec![
            mcp_call("inspect", json!({"library":"Alias","select":["/name"]})),
            library_replace(1, json!({"library":"Alias"})),
        ],
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn mcp_library_inspects_file_bytes_and_rejects_a_stale_digest() {
    use sha2::{Digest, Sha256};

    let home = workspace();
    let library = library_fixture(&home);
    let results = mcp_results_with_library(
        &home,
        &["mcp"],
        vec![
            mcp_call("inspect", json!({"library":true})),
            mcp_call("inspect", json!({"library":"Cove","select":["/name"]})),
        ],
        Some(&library),
    );
    assert_eq!(mcp_payload(&results[0])["projects"], json!(["Cove"]));
    let project = mcp_payload(&results[1]);
    assert_eq!(project["library"], "Cove");
    assert_eq!(project["fields"], json!({"/name":{"value":"Cove lamp"}}));
    assert_eq!(
        project["sha256"],
        format!("{:x}", Sha256::digest(cove_source().as_bytes()))
    );

    fs::write(
        library.join("Cove.json"),
        cove_source().replace("Cove lamp", "Updated lamp"),
    )
    .unwrap();
    reject_library_calls(
        &home,
        Some(&library),
        vec![library_replace(
            1,
            json!({"library":"Cove","sha256":project["sha256"]}),
        )],
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn mcp_library_revisions_survive_removal_with_and_without_a_patch() {
    let home = workspace();
    let library = library_fixture(&home);
    let project = mcp_results_with_library(
        &home,
        &["mcp"],
        vec![mcp_call(
            "inspect",
            json!({"library":"Cove","select":["/name"]}),
        )],
        Some(&library),
    );
    let project = mcp_payload(&project[0]);
    let digest = project["sha256"].as_str().unwrap();
    let results = mcp_results_with_library(
        &home,
        &["mcp"],
        vec![
            library_replace(1, json!({"library":"Cove"})),
            library_replace(
                2,
                json!({"library":"Cove","sha256":digest,"changes":{
                    "name":"Patched lamp","materials":{"shell":{"color":"#123456"}}
                }}),
            ),
        ],
        Some(&library),
    );
    assert_eq!(mcp_payload(&results[0])["revision"], 2);
    assert_eq!(mcp_payload(&results[1])["revision"], 3);
    assert_eq!(
        fs::read_to_string(library.join("Cove.json")).unwrap(),
        cove_source()
    );
    fs::remove_dir_all(library).unwrap();

    let reopened = mcp_results(
        &home,
        &["mcp"],
        vec![
            mcp_call("inspect", json!({"revision":2})),
            mcp_call("inspect", json!({})),
        ],
    );
    let original = mcp_payload(&reopened[0]);
    let current = mcp_payload(&reopened[1]);
    assert_eq!(current["revision"], 3);
    let mut expected = original["scene"].clone();
    assert_eq!(expected["name"], "Cove lamp");
    assert_eq!(expected["materials"]["base"]["color"], "#364758");
    assert_eq!(expected["materials"]["shell"]["color"], "#ed9456");
    expected["name"] = json!("Patched lamp");
    expected["materials"]["shell"]["color"] = json!("#123456");
    assert_eq!(current["scene"], expected);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn mcp_index_lists_only_invoke_and_describe_and_preserves_inspect() {
    let home = workspace();
    let normal = mcp_results(&home, &["mcp"], vec![mcp_call("inspect", json!({}))]);
    let indexed = mcp_results(
        &home,
        &["mcp", "--index"],
        vec![
            json!({"method":"tools/list"}),
            mcp_call("describe", json!({"tool":"render"})),
            mcp_call("invoke", json!({"tool":"inspect"})),
        ],
    );
    let mut names: Vec<_> = indexed[0]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    names.sort_unstable();
    assert_eq!(names, ["describe", "invoke"]);
    let render = mcp_payload(&indexed[1]);
    assert_eq!(render["name"], "render");
    assert!(render["inputSchema"]["properties"]["inline"].is_object());
    assert_eq!(mcp_payload(&indexed[2]), mcp_payload(&normal[0]));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn mcp_index_render_respects_inline() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let home = workspace();
    let render = |inline| {
        mcp_call(
            "invoke",
            json!({"tool":"render","args":{"width":64,"height":64,"samples":1,"inline":inline}}),
        )
    };
    let results = mcp_results(
        &home,
        &["mcp", "--index", "render"],
        vec![render(true), render(false)],
    );
    for (result, inline) in results.iter().zip([true, false]) {
        let receipt = mcp_payload(result);
        let png = fs::read(receipt["png"].as_str().unwrap()).unwrap();
        let content = result["content"].as_array().unwrap();
        assert_eq!(content.len(), if inline { 2 } else { 1 });
        if inline {
            assert_eq!(content[1]["type"], "image");
            assert_eq!(content[1]["mimeType"], "image/png");
            assert_eq!(
                STANDARD
                    .decode(content[1]["data"].as_str().unwrap())
                    .unwrap(),
                png
            );
        }
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn mcp_index_enforces_scope_and_validates_invoke_envelopes() {
    let home = workspace();
    let results = mcp_results(
        &home,
        &["mcp", "--index", "inspect"],
        vec![
            mcp_call("invoke", json!({"tool":"renders"})),
            mcp_call("describe", json!({"tool":"renders"})),
            mcp_call("invoke", json!({"tool":"unknown_tool"})),
            mcp_call("inspect", json!({})),
            mcp_call("renders", json!({})),
            mcp_call("invoke", json!({"args":{}})),
            mcp_call("invoke", json!({"tool":42})),
            mcp_call("invoke", json!({"tool":"inspect","args":[]})),
            mcp_call("invoke", json!({"tool":"inspect","extra":true})),
            mcp_call("invoke", json!({"tool":"inspect","args":{}})),
        ],
    );
    let (valid, rejected) = results.split_last().unwrap();
    for (id, result) in rejected.iter().enumerate() {
        assert_eq!(result["isError"], true, "request {id}: {result}");
    }
    assert!(mcp_payload(valid)["revision"].is_number());
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn jewelry_without_node() {
    let home = workspace();
    let cli = |tool: &str, args: Value| -> Value {
        serde_json::from_str(&run(&home, &[tool, "-"], &args.to_string())).unwrap()
    };
    let scene: Value = serde_json::from_str(include_str!("../../examples/allegra.json")).unwrap();
    let saved = cli("replace", json!({"base":1,"label":"Band","scene":scene}));
    assert_eq!(saved["scene"]["parameters"]["innerDiameter"], 16.5);
    assert!(saved["scene"].get("shapes").is_none());
    assert_eq!(cli("inspect", json!({"select":[]}))["objects"], 180);
    let change = cli(
        "edit",
        json!({"base":2,"label":"Resize","changes":{"parameters":{"innerDiameter":22}}}),
    );
    assert_eq!(change["revision"], 3);
    assert_eq!(cli("inspect", json!({"select":[]}))["objects"], 230);
    let shot = cli("render", json!({"width":80,"height":64,"samples":1}));
    assert!(Path::new(shot["png"].as_str().unwrap()).is_file());
    // Measuring sample variance for denoising must leave adaptive termination
    // and the spectral sample cycle untouched.
    let mut args = json!({"width":64,"height":64,"samples":72,"adaptive":true,
        "sampler":"progressive","changes":{"materials":{"stone":{"dispersion":0.044}}}});
    let raw = cli("render", args.clone());
    args["denoise"] = json!("guided");
    let guided = cli("render", args.clone());
    args["denoise"] = json!("robust");
    let robust = cli("render", args.clone());
    args["denoise"] = json!("diffuse");
    let diffuse = cli("render", args.clone());
    args["denoise"] = json!("smooth");
    let smooth = cli("render", args.clone());
    args["denoise"] = json!("studio");
    let studio = cli("render", args);
    assert_eq!(studio["denoise"], "studio");
    assert_eq!(studio["sampling"], raw["sampling"]);
    assert_eq!(smooth["denoise"], "smooth");
    assert_eq!(raw["sampling"], smooth["sampling"]);
    assert_eq!(diffuse["denoise"], "diffuse");
    assert_eq!(raw["sampling"], diffuse["sampling"]);
    assert_eq!(robust["denoise"], "robust");
    assert_eq!(raw["sampling"], robust["sampling"]);
    assert_eq!(raw["sampling"], guided["sampling"]);
    assert_eq!(guided["sampling"]["total"].as_u64().unwrap() % 24, 0);
    let export: Value =
        serde_json::from_str(&run(&home, &["compile_glb"], &change["scene"].to_string())).unwrap();
    assert_eq!(export["instances"], 230);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn animated_revision_without_node() {
    let home = workspace();
    let cli = |tool: &str, args: Value| -> Value {
        serde_json::from_str(&run(&home, &[tool, "-"], &args.to_string())).unwrap()
    };
    let scene: Value = serde_json::from_str(include_str!("../../examples/animation.json")).unwrap();
    cli("replace", json!({"base":1,"label":"Vane","scene":scene}));
    let pose = cli(
        "sample",
        json!({"time":5,"select":["/parts/vane/rotation","/camera/span"]}),
    );
    assert_eq!(pose["revision"], 2);
    assert_eq!(pose["fields"]["/parts/vane/rotation"]["value"][2], 90.);
    assert_eq!(pose["fields"]["/camera/span"]["value"], 19.5);
    let still = cli("sample", json!({"time":2,"freeze":true}));
    assert!(still.get("animation").is_none());
    assert_eq!(still["parts"]["vane"]["position"][2], 7.);
    let animated = cli("export_glb", json!({"motion":{"fps":30}}));
    let rest = cli("export_glb", json!({}));
    assert!(animated["bytes"].as_u64() > rest["bytes"].as_u64());
    let shot = cli(
        "render",
        json!({"time":1,"width":80,"height":64,"samples":1}),
    );
    assert_eq!(shot["revision"], 2);
    let saved = cli(
        "edit",
        json!({"base":2,"label":"Remove motion","changes":{"animation":null}}),
    );
    assert!(saved["scene"].get("animation").is_none());
    assert_eq!(cli("inspect", json!({"revision":2}))["scene"], scene);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn plate_without_node() {
    let home = workspace();
    let source = include_str!("../../examples/flange.json");
    let scene: Value = serde_json::from_str(source).unwrap();
    let save = json!({"base":1,"label":"Flange","scene":scene});
    let saved: Value =
        serde_json::from_str(&run(&home, &["replace", "-"], &save.to_string())).unwrap();
    assert_eq!(saved["scene"]["shapes"], scene["shapes"]);
    let export: Value = serde_json::from_str(&run(&home, &["export_glb", "{}"], "")).unwrap();
    let direct: Value = serde_json::from_str(&run(&home, &["compile_glb"], source)).unwrap();
    let bytes = |v: &Value| fs::read(v["asset"].as_str().unwrap()).unwrap();
    assert_eq!(bytes(&direct), bytes(&export));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn bake_physics_without_node() {
    let home = workspace();
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/native-tray.json")).unwrap();
    run(
        &home,
        &["replace", "-"],
        &json!({"base":1,"label":"Tray","scene":scene}).to_string(),
    );
    let requests=[json!({"steps":0}), json!({"steps":10001}),json!({"steps":2,"fps":60}),json!({"steps":53})].map(|motion|
        json!({"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":"export_glb","arguments":{"revision":2,"motion":motion}}}).to_string());
    let replies = run(&home, &[], &requests.join("\n"));
    let lines: Vec<Value> = replies
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(lines.len(), 4);
    for line in &lines[..3] {
        assert_eq!(line["result"]["isError"], true)
    }
    let receipt: Value =
        serde_json::from_str(lines[3]["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(receipt["revision"], 2);
    let bytes = fs::read(receipt["asset"].as_str().unwrap()).unwrap();
    let length = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
    let doc: Value = serde_json::from_slice(&bytes[20..20 + length]).unwrap();
    let samplers = doc["animations"][0]["samplers"].as_array().unwrap();
    assert_eq!(samplers.len(), 2);
    assert_eq!(samplers[0]["input"], samplers[1]["input"]);
    let clock = &doc["accessors"][samplers[0]["input"].as_u64().unwrap() as usize];
    assert_eq!(clock["count"], 107);
    assert!((clock["max"][0].as_f64().unwrap() - 53. / 120.).abs() < 1e-7);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn simulate_and_render_saved_physics_without_node() {
    let home = workspace();
    let cli = |name: &str, args: Value| -> Value {
        serde_json::from_str(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/native-tray.json")).unwrap();
    assert_eq!(
        cli(
            "replace",
            json!({"base":1,"label":"Tray","scene":scene,"select":[]})
        )["revision"],
        2
    );
    let args = json!({"revision":2,"steps":19,"stride":5});
    let report = cli("simulate", args.clone());
    let frames = report["frames"].as_array().unwrap();
    assert_eq!(
        frames
            .iter()
            .map(|f| f["step"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        [0, 5, 10, 15, 19]
    );
    let marble = &frames[1]["motion"]["marble"];
    let t = 5. / 120.;
    let z = 50. - 9810. * t * t / 2.;
    assert!((marble["centerMm"][2].as_f64().unwrap() - z).abs() < 1e-10);
    assert!(frames
        .iter()
        .all(|f| f["contacts"].as_array().unwrap().is_empty()));
    assert_eq!(
        report["contactSpans"],
        json!([{"pair":["marble","tray"],"firstStep":12,"lastStep":12}])
    );
    let request = |args: Value| {
        json!({"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":"simulate","arguments":args}}).to_string()
    };
    let mut bad = scene["physics"].clone();
    bad["bodies"]["marble"]["ccd"] = json!("invalid");
    let replies = run(
        &home,
        &[],
        &[
            request(json!({"steps":1,"changes":{"physics":bad}})),
            request(json!({"steps":10001})),
            request(args),
        ]
        .join("\n"),
    );
    let lines: Vec<Value> = replies
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    for line in &lines[..2] {
        assert_eq!(line["result"]["isError"], true);
    }
    let replay: Value =
        serde_json::from_str(lines[2]["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(report, replay);
    let shot = cli(
        "render",
        json!({"changes":report["changes"],"width":80,"height":64,"samples":1}),
    );
    assert!(Path::new(shot["png"].as_str().unwrap()).exists());
    let saved = cli("renders", json!({"includeScene":true}));
    assert_eq!(
        saved[0]["scene"]["parts"]["marble"]["position"],
        frames.last().unwrap()["motion"]["marble"]["centerMm"]
    );
    assert!(saved[0]["scene"].get("physics").is_none());
    let original = cli("inspect", json!({}));
    assert_eq!(original["revision"], 2);

    assert_eq!(original["scene"]["physics"], scene["physics"]);
    assert_eq!(
        original["scene"]["parts"]["marble"]["position"],
        scene["parts"]["marble"]["position"]
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn play_inline_sandbox_without_node() {
    let home = workspace();
    let source: Value =
        serde_json::from_str(include_str!("../../examples/cargo-push.json")).unwrap();
    let route: Value =
        serde_json::from_str(include_str!("../../examples/replays/cargo-push.json")).unwrap();
    let args = json!({"scene":source,"inputs":route["inputs"]});
    let cli: Value =
        serde_json::from_str(&run(&home, &["replay_game", "-"], &args.to_string())).unwrap();
    assert_eq!(cli["status"], "won");
    assert_eq!(cli["ticks"], 165);
    assert_eq!(cli["score"], 1);
    assert_eq!(cli["events"][0]["tick"], 29);
    assert_eq!(cli["events"][3]["type"], "won");
    let request = |arguments: Value| {
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"replay_game","arguments":arguments}}).to_string()
    };
    let mut requests = Vec::new();
    for (path, bad) in [
        ("/scene/game/player", json!("dock")),
        ("/scene/game/rules/0/on/other", json!("missing")),
        ("/scene/game/rules/0/on", json!({"type":"timer","ticks":0})),
        (
            "/scene/game/rules/0/actions/0",
            json!({"type":"reset","target":"dock"}),
        ),
        (
            "/scene/game/rules/0/on",
            json!({"type":"enter","entity":"crate"}),
        ),
        (
            "/scene/game/entities/tug",
            json!({"sensor":{"radius":1,"watch":"dock"}}),
        ),
        (
            "/scene/game/rules/0/actions/0",
            json!({"type":"force","target":"crate","ticks":0,"newtons":[1,0,0]}),
        ),
        (
            "/scene/game/rules/0/actions/0",
            json!({"type":"force","target":"dock","ticks":1,"newtons":[1,0,0]}),
        ),
        ("/inputs/0/ticks", json!(601)),
        ("/inputs/0/x", json!(1.1)),
    ] {
        let mut invalid = args.clone();
        *invalid.pointer_mut(path).unwrap() = bad;
        requests.push(request(invalid));
    }
    let invalid_count = requests.len();
    let mut idle = args.clone();
    idle["inputs"][0]["x"] = json!(0);
    requests.push(request(idle));
    requests.push(request(args));
    let output = run(&home, &[], &requests.join("\n"));
    let lines: Vec<Value> = output
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(lines.len(), requests.len());
    for line in &lines[..invalid_count] {
        assert_eq!(line["result"]["isError"], true);
    }
    let read = |i: usize| {
        serde_json::from_str::<Value>(lines[i]["result"]["content"][0]["text"].as_str().unwrap())
            .unwrap()
    };
    let idle = read(invalid_count);
    assert_eq!(idle["status"], "playing");
    assert_eq!(idle["ticks"], 240);
    assert_eq!(idle["score"], 0);
    assert_eq!(read(invalid_count + 1), cli);
    assert_eq!(fs::read_dir(&home).unwrap().count(), 0);
    fs::remove_dir_all(home).unwrap();
}

#[cfg(feature = "gpu")]
#[test]
#[ignore = "opens three windows and requires a GPU that supports direct presentation"]
fn direct_window_replay() {
    let home = workspace();
    let play = |mode: &str, capture: bool| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_agentic3d"));
        command
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .env("AGENTIC3D_HOME", &home)
            .env("AGENTIC3D_VIEWPORT", "gpu")
            .env("AGENTIC3D_PRESENT", mode)
            .args([
                "play",
                "../examples/cargo-push.json",
                "../examples/replays/cargo-push.json",
            ]);
        if capture {
            command.arg(home.join(format!("{mode}.png")));
        }
        let output = command.output().unwrap();
        let log = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "{log}");
        if mode == "direct" {
            assert!(log.contains("presentation: direct"), "{log}");
            assert_eq!(
                log.matches("capture readback").count(),
                usize::from(capture),
                "{log}"
            );
            assert!(log.contains("frames, 2 HUD uploads"), "{log}");
            assert!(!log.contains("presentation: 0 frames"), "{log}");
        }
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let live = play("direct", false);
    assert_eq!(live["status"], "won");
    assert_eq!(live["ticks"], 165);
    assert_eq!(live, play("direct", true));
    assert_eq!(live, play("readback", true));
    let direct = fs::read(home.join("direct.png")).unwrap();
    let reference = fs::read(home.join("readback.png")).unwrap();
    assert!(
        direct == reference,
        "Window capture changed the rendered frame or HUD"
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn native_trace_uses_end_of_tick_breakpoints_and_independent_pages() {
    let home = workspace();
    let mut scene: Value =
        serde_json::from_str(include_str!("../../examples/cargo-push.json")).unwrap();
    scene["game"]["goal"] = json!(1000);
    scene["game"]["rules"] = json!([{
        "on":{"type":"timer","ticks":1},
        "actions":[{"type":"score","amount":1}]
    }]);
    let args = json!({"scene":scene,"inputs":[{"x":0,"y":0,"ticks":200}],
        "trace":{"watch":["crate","tug"],"sampleTicks":[200,97,0,2,97],"offset":1,"limit":2}});
    let data: Value =
        serde_json::from_str(&run(&home, &["replay_game", "-"], &args.to_string())).unwrap();
    assert_eq!(data["count"], 600);
    assert_eq!(data["nextOffset"], 3);
    assert_eq!(data["rules"][0]["fired"], 200);
    assert_eq!(data["timeline"][0]["type"], "timer");
    assert_eq!(data["timeline"][1]["type"], "score");
    assert_eq!(
        data["samples"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["tick"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        vec![0, 2, 97, 200]
    );
    assert_eq!(data["samples"][2]["score"], 97);
    let call = |trace: Value| {
        let mut input = args.clone();
        input["trace"] = trace;
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"replay_game","arguments":input}}).to_string()
    };
    let requests = [
        call(json!({"watch":["noSuchPart"]})),
        call(json!({"stride":0})),
        call(json!({"sampleTicks":[201]})),
        call(json!({"stride":1,"sampleTicks":[2]})),
        call(json!({"stop":{"kind":"rule","index":1}})),
        call(json!({"watch":null})),
        call(json!({"stop":{"kind":"event","type":"unknown"}})),
        call(json!({"offset":3,"stop":{"kind":"rule","index":0}})),
    ];
    let output = run(&home, &[], &requests.join("\n"));
    let mut replies: Vec<Value> = output
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(replies.len(), requests.len());
    let success = replies.pop().unwrap();
    for reply in replies {
        assert_eq!(reply["result"]["isError"], true);
    }
    let report: Value =
        serde_json::from_str(success["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(report["count"], 3);
    assert_eq!(report["timeline"], json!([]));
    assert_eq!(report["breakpoint"]["decision"], "fired");
    assert_eq!(report["samples"][1]["score"], 1);
    assert_eq!(report["samples"][1]["tick"], 1);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn saved_games_validate_before_commit_and_replay_pinned_revisions() {
    let home = workspace();
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/lantern-run.json")).unwrap();
    let recording: Value =
        serde_json::from_str(include_str!("../../examples/replays/lantern-run.json")).unwrap();
    let inputs = &recording["inputs"];
    let cli = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let reject = |name: &str, args: Value| {
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}});
        let response: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
        assert_eq!(response["result"]["isError"], true, "{response}");
    };
    let saved = cli(
        "replace",
        json!({"base":1,"label":"Lanterns","scene":scene,"select":[]}),
    );
    assert_eq!(saved["revision"], 2);
    let original = cli("replay_game", json!({"revision":2,"inputs":inputs}));
    assert_eq!(original["status"], "won");
    assert_eq!(original["revision"], 2);
    let frame = cli("sample", json!({"replay":recording}));
    for key in ["game", "physics", "prefabs", "instances"] {
        assert!(frame.get(key).is_none());
    }
    assert_eq!(frame["camera"], original["camera"]);
    for hidden in original["hidden"].as_array().unwrap() {
        assert!(frame["parts"].get(hidden.as_str().unwrap()).is_none());
    }
    let shot = cli(
        "render",
        json!({"replay":recording,"width":80,"height":64,"samples":1}),
    );
    assert_eq!(
        shot["replay"],
        json!({"tick":630,"requestedTick":660,"status":"won","score":4})
    );
    let gallery = cli("renders", json!({"includeScene":true}));
    assert_eq!(gallery[0]["replay"], shot["replay"]);
    assert_eq!(gallery[0]["scene"], frame);
    assert_eq!(
        cli("export_glb", json!({"replay":recording}))["replay"],
        shot["replay"]
    );
    assert_eq!(cli("inspect", json!({}))["scene"], scene);
    reject("sample", json!({}));
    reject("sample", json!({"replay":{"inputs":inputs,"tick":661}}));
    reject("sample", json!({"replay":{"inputs":inputs,"tick":null}}));
    reject(
        "sample",
        json!({"replay":{"inputs":inputs,"tick":0,"bad":1}}),
    );
    reject("sample", json!({"replay":recording,"time":0}));
    reject("render", json!({"replay":recording,"freeze":true}));
    reject("export_glb", json!({"replay":recording,"motion":{}}));
    reject(
        "replay_game",
        json!({"revision":2,"scene":scene,"inputs":inputs}),
    );
    reject("replay_game", json!({"inputs":inputs}));
    reject("replay_game", json!({"revision":3,"inputs":inputs}));
    for changes in [
        json!({"instances":{"lamp0":null}}),
        json!({"prefabs":{"lantern":null}}),
        json!({"physics":null}),
        json!({"game":{"mode":"sandbox"}}),
    ] {
        reject(
            "edit",
            json!({"base":2,"label":"Invalid","changes":changes}),
        );
    }
    let changes = json!({"instances":{"lamp0":{"position":[-115,-25,0]}}});
    let preview = cli(
        "replay_game",
        json!({"revision":2,"inputs":inputs,"changes":changes}),
    );
    assert_eq!(preview["score"], 3);
    assert_eq!(cli("inspect", json!({"select":[]}))["revision"], 2);
    let edit = json!({"base":2,"label":"Move lamp","changes":changes,"select":["/instances/lamp0/prefab"]});
    let moved = cli("edit", edit.clone());
    assert_eq!(
        moved["fields"]["/instances/lamp0/prefab"]["value"],
        "lantern"
    );
    reject("edit", edit);
    let trace = cli(
        "replay_game",
        json!({"revision":3,"inputs":inputs,"trace":{"sampleTicks":[30]}}),
    );
    assert_eq!(trace["revision"], 3);
    assert_eq!(trace["samples"][2]["score"], 3);
    assert_eq!(
        cli("replay_game", json!({"revision":2,"inputs":inputs})),
        original
    );
    let restored = cli(
        "restore",
        json!({"base":3,"label":"Undo","revision":2,"select":[]}),
    );
    assert_eq!(restored["revision"], 4);
    let mut expected = original;
    expected["revision"] = json!(4);
    assert_eq!(
        cli("replay_game", json!({"revision":4,"inputs":inputs})),
        expected
    );
    let export = cli("export_glb", json!({"revision":4}));
    assert_eq!(export["instances"], 87);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn collision_filters_validate_switch_and_restore() {
    let home = workspace();
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/prism-lock.json")).unwrap();
    let mut args: Value =
        serde_json::from_str(include_str!("../../examples/replays/prism-lock.json")).unwrap();
    args["scene"] = scene;
    let play = |a: &Value| {
        serde_json::from_str::<Value>(&run(&home, &["replay_game", "-"], &a.to_string())).unwrap()
    };
    let result = play(&args);
    assert_eq!(result["status"], "won");
    assert_eq!(result["ticks"], 422);
    assert!(result.get("collisionOverrides").is_none());
    args["trace"] = json!({"stop":{"kind":"event","type":"collisions","entity":"pearl"}});
    let trace = play(&args);
    assert_eq!(trace["breakpoint"]["tick"], 121);
    assert_eq!(
        trace["samples"].as_array().unwrap().last().unwrap()["objects"]["pearl"]["collidesWith"],
        json!(["default", "foam"])
    );

    let mut cargo: Value =
        serde_json::from_str(include_str!("../../examples/cargo-push.json")).unwrap();
    cargo["physics"]["bodies"]["crate"]["collidesWith"] = json!([]);
    cargo["game"]["rules"] = json!([
        {"once":true,"on":{"type":"timer","ticks":1},"actions":[{"type":"collisions","target":"crate","collidesWith":["default"]}]},
        {"once":true,"on":{"type":"timer","ticks":2},"actions":[{"type":"collisions","target":"crate"}]}
    ]);
    let restored = play(&json!({"scene":cargo,"inputs":[{"x":1,"y":0,"ticks":60}]}));
    assert_eq!(restored["centersMm"]["crate"][0], -14.);
    assert!(restored["centersMm"]["tug"][0].as_f64().unwrap() > -20.);
    assert!(restored.get("collisionOverrides").is_none());
    for (key, bad) in [
        ("/scene/physics/bodies/pearl/layer", json!("constructor")),
        ("/scene/physics/bodies/pearl/layer", json!("bad name")),
        ("/scene/game/rules/0/actions/0/target", json!("finish")),
        (
            "/scene/game/rules/0/actions/0/collidesWith",
            json!(["unknown"]),
        ),
        (
            "/scene/game/rules/0/actions/0/collidesWith",
            json!(["foam", "foam"]),
        ),
        ("/scene/game/rules/0/actions/0/collidesWith", Value::Null),
    ] {
        let mut invalid = args.clone();
        *invalid.pointer_mut(key).unwrap() = bad;
        let req = json!({"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":"replay_game","arguments":invalid}});
        let reply: Value = serde_json::from_str(&run(&home, &[], &req.to_string())).unwrap();
        assert_eq!(reply["result"]["isError"], true, "{key}");
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn impact_rules_keep_first_hit_even_outside_log_page() {
    let home = workspace();
    let mut scene: Value = serde_json::from_str(include_str!("../../examples/tempo.json")).unwrap();
    let mut args: Value =
        serde_json::from_str(include_str!("../../examples/replays/tempo.json")).unwrap();
    let replay = |v: &Value| {
        serde_json::from_str::<Value>(&run(&home, &["replay_game", "-"], &v.to_string())).unwrap()
    };
    args["scene"] = scene.clone();
    args["trace"] = json!({"stride":250,"offset":1000,"stop":{"kind":"rule","index":1},"impactLog":{"minClosingMmS":45,"limit":1}});
    let stopped = replay(&args);
    assert_eq!(stopped["impactLog"]["total"], 1);
    assert_eq!(stopped["timeline"], json!([]));
    let hit = &stopped["breakpoint"]["impact"];
    assert_eq!(hit["tick"], 391);
    assert!((23.0..24.0).contains(&hit["closingMmS"].as_f64().unwrap()));
    args["trace"]["impactLog"] =
        json!({"pair":["echo","pulse"],"maxClosingMmS":34,"minClosingMmS":16});
    assert_eq!(replay(&args)["impactLog"]["events"], json!([hit]));
    for bad in [
        json!({"limit":0}),
        json!({"pair":["pulse","pulse"]}),
        json!({"pair":["unknown","pulse"]}),
        json!({"minClosingMmS":2,"maxClosingMmS":1}),
        json!({"unknown":3}),
        Value::Null,
    ] {
        args["trace"]["impactLog"] = bad;
        let req = json!({"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":"replay_game","arguments":args}});
        let reply: Value = serde_json::from_str(&run(&home, &[], &req.to_string())).unwrap();
        assert_eq!(reply["result"]["isError"], true);
    }
    for (name, x) in [("beat", 7.04), ("echo", -7.04)] {
        scene["parts"][name]["position"] = json!([x, 0, 4]);
        scene["physics"]["bodies"][name]["restitution"] = json!(1);
    }
    scene["physics"]["bodies"]["pulse"]["velocity"] = json!([36, 0, 0]);
    scene["physics"]["bodies"]["pulse"]["restitution"] = json!(1);
    scene["game"]["entities"] = json!({});
    let rule = |load| json!({"on":{"type":"impact","entity":"beat","other":"pulse","minNormalImpulseKgMmS":load},"actions":[{"type":"score","amount":1}]});
    scene["game"]["rules"] = json!([rule(71), rule(73)]);
    let result =
        replay(&json!({"scene":scene,"inputs":[{"x":0,"y":0,"ticks":1}],"trace":{"impactLog":{}}}));
    assert_eq!(result["impactLog"]["total"], 4);
    assert_eq!(result["rules"][0]["fired"], 1);
    assert_eq!(result["rules"][1]["fired"], 0);
    let first = result["timeline"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["kind"] == "rule")
        .unwrap();
    assert_eq!(first["impact"], result["impactLog"]["events"][0]);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn time_action_retimes_a_saved_game_without_node_or_edits() {
    let home = workspace();
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/glide-relay.json")).unwrap();
    let inputs = json!([
        {"x":0,"y":0,"ticks":2,"action":true},
        {"x":0.5,"y":0,"ticks":2,"action":true},
        {"x":0,"y":0,"ticks":4},
        {"x":0,"y":0,"ticks":1,"action":true},
        {"x":0,"y":0,"ticks":5}
    ]);
    let call = |cmd: &str, args: Value| {
        let line = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":cmd,"arguments":args}});
        let response: Value = serde_json::from_str(&run(&home, &[], &line.to_string())).unwrap();
        response["result"].clone()
    };
    let ok = |cmd: &str, args: Value| {
        let result = call(cmd, args);
        assert_ne!(result["isError"], true, "{result}");
        serde_json::from_str::<Value>(result["content"][0]["text"].as_str().unwrap()).unwrap()
    };
    ok(
        "replace",
        json!({"scene":scene,"label":"Timing","base":1,"select":[]}),
    );
    let before = ok("inspect", json!({}));
    let args = json!({"revision":2,"inputs":inputs,"rule":0,"press":1,"hold":2,"from":1,"through":13,"substeps":[2,2,1],"payloads":[{"glider":1.1}]});
    let result = ok("time_action", args.clone());
    assert_eq!(result["revision"], 2);
    assert_eq!(result["conflicts"], json!([{"from":7,"through":10}]));
    assert_eq!(
        result["shared"],
        json!([{"from":1,"through":6},{"from":11,"through":13}])
    );
    assert_eq!(result["selected"], 3);
    assert_eq!(result["levels"].as_array().unwrap().len(), 4);
    for level in result["levels"].as_array().unwrap() {
        assert_eq!(level["baseline"]["hit"], 9);
        assert_eq!(level["selected"]["hit"], 3);
    }
    let mut gated = scene["game"].clone();
    gated["rules"][0]["minScore"] = json!(1);
    let mut variant = args.clone();
    variant["changes"] = json!({"game":gated});
    let miss = ok("time_action", variant);
    assert_eq!(miss["selected"], Value::Null);
    assert_eq!(miss["replay"], Value::Null);
    assert_eq!(miss["shared"], json!([]));
    for invalid in [
        json!({"press":0}),
        json!({"press":3}),
        json!({"press":null}),
        json!({"from":0}),
        json!({"hold":3}),
        json!({"through":0}),
        json!({"rule":4}),
        json!({"payloads":[{"missing":1}]}),
        json!({"payloads":[{"glider":0}]}),
        json!({"backends":["rapier"]}),
        json!({"substeps":[9]}),
        json!({"scene":scene}),
        json!({"inputs":[{"ticks":600,"x":0,"y":0}],"through":257}),
        json!({"inputs":[{"ticks":600,"x":0,"y":0}],"through":200}),
    ] {
        let mut bad = args.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(invalid.as_object().unwrap().clone());
        assert_eq!(call("time_action", bad.clone())["isError"], true, "{bad}");
    }
    assert_eq!(before, ok("inspect", json!({})));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn shape_sensor_exit_is_observable_without_node() {
    let home = workspace();
    let cli = |name: &str, args: Value| -> Value {
        serde_json::from_str(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/signal-run.json")).unwrap();
    let route: Value =
        serde_json::from_str(include_str!("../../examples/replays/signal-run.json")).unwrap();
    cli(
        "replace",
        json!({"base":1,"label":"Signal","scene":scene,"select":[]}),
    );
    let stationary = cli("simulate", json!({"revision":2,"steps":1}));
    assert_eq!(
        stationary["frames"][1]["sensors"],
        json!({"events":[],"overlaps":[]})
    );
    let stop = json!({"kind":"sensor","phase":"end","entity":"pad0","other":"disc"});
    let trace = cli(
        "replay_game",
        json!({"revision":2,"inputs":route["inputs"],"trace":{"watch":["disc"],"stop":stop}}),
    );
    let mut expected = stop;
    expected["tick"] = json!(37);
    expected["substep"] = json!(1);
    assert_eq!(trace["breakpoint"], expected);
    let last = trace["samples"].as_array().unwrap().last().unwrap();
    assert_eq!(
        last["sensors"],
        json!({"overlaps":[],"events":[{"sensor":"pad0","other":"disc","phase":"end","substep":1}]})
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn walk_and_reset_a_saved_character_without_node() {
    let home = workspace();
    let cli = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/beacon-steps.json")).unwrap();
    let route: Value =
        serde_json::from_str(include_str!("../../examples/replays/beacon-steps.json")).unwrap();
    cli(
        "replace",
        json!({"base":1,"label":"Beacon","scene":scene,"select":[]}),
    );
    let sim = cli("simulate", json!({"revision":2,"steps":3}));
    assert_eq!(sim["diagnostics"]["substeps"], 3);
    assert_eq!(sim["frames"][1]["characters"]["pip"]["ground"], "pier0");
    let replay = json!({"revision":2,"inputs":route["inputs"]});
    let win = cli("replay_game", replay);
    assert_eq!(win["ticks"], 117);
    assert_eq!(win["status"], "won");
    assert_eq!(win["characters"]["pip"]["ground"], "ramp");
    let jump = cli(
        "sample",
        json!({"replay":{"inputs":route["inputs"],"tick":58}}),
    );
    let position = &jump["parts"]["pip"]["position"];
    assert_eq!(position[0], -2.);
    assert!((position[2].as_f64().unwrap() - 15.904166666666667).abs() < 1e-9);
    let mut reset = scene;
    reset["game"]["rules"] =
        json!([{"on":{"type":"timer","ticks":58},"actions":[{"type":"reset","target":"pip"}]}]);
    let report = cli(
        "replay_game",
        json!({"scene":reset,"inputs":[{"x":1,"y":0,"ticks":57},{"x":1,"y":0,"action":true,"ticks":2}]}),
    );
    assert_eq!(report["characters"]["pip"]["ground"], "pier0");
    assert_eq!(report["centersMm"]["pip"], json!([-59., 0., 5.]));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn mesh_support_regions_trigger_once_and_validate_face_ids() {
    let home = workspace();
    let mut scene: Value =
        serde_json::from_str(include_str!("../../examples/skywell.json")).unwrap();
    let route: Value =
        serde_json::from_str(include_str!("../../examples/replays/skywell.json")).unwrap();
    scene["game"]["goal"] = json!(2);
    scene["game"]["rules"] = json!([{
        "on":{"type":"support","entity":"pip","ground":"deck","phase":"begin","triangles":[10,11]},
        "actions":[{"type":"score","amount":1}]
    }]);
    let cli = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    cli(
        "replace",
        json!({"base":1,"label":"Skywell","scene":scene,"select":[]}),
    );
    let stopped = cli(
        "simulate",
        json!({"revision":2,"steps":100,"stride":100,"stop":{"kind":"support","entity":"pip","phase":"begin","ground":"deck"}}),
    );
    assert_eq!(stopped["breakpoint"]["tick"], 1);
    assert_eq!(stopped["breakpoint"]["triangle"], 0);
    assert_eq!(stopped["frames"][1]["step"], 1);
    assert_eq!(stopped["diagnostics"]["substeps"], 1);
    let mut args = json!({"scene":scene,"inputs":route["inputs"],"trace":{"stride":120}});
    let trace: Value =
        serde_json::from_str(&run(&home, &["replay_game", "-"], &args.to_string())).unwrap();
    assert_eq!(trace["rules"][0]["fired"], 1);
    let row = trace["timeline"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["kind"] == "rule")
        .unwrap();
    assert_eq!(row["tick"], 68);
    assert_eq!(
        row["support"],
        json!({"entity":"pip","phase":"begin","ground":"deck","triangle":11,"substep":1})
    );
    for bad in [
        json!({"ground":"deck","triangles":[12]}),
        json!({"ground":"deck","triangles":[]}),
        json!({"triangles":[1]}),
        json!({"ground":"star"}),
        json!({"ground":"pip"}),
    ] {
        args["trace"]["stop"] = bad;
        let stop = &mut args["trace"]["stop"];
        stop["kind"] = json!("support");
        stop["phase"] = json!("begin");
        stop["entity"] = json!("pip");
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"replay_game","arguments":args}});
        let response: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
        assert_eq!(response["result"]["isError"], true, "{response}");
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn moving_platform_capture_is_frozen_and_replayable() {
    let home = workspace();
    let cli = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let scene: Value = serde_json::from_str(include_str!("../../examples/tide-dial.json")).unwrap();
    let route: Value =
        serde_json::from_str(include_str!("../../examples/replays/tide-dial.json")).unwrap();
    cli(
        "replace",
        json!({"base":1,"label":"Dial","scene":scene,"select":[]}),
    );
    let capture = cli(
        "sample",
        json!({"replay":{"inputs":route["inputs"],"tick":90}}),
    );
    for field in ["animation", "game", "physics"] {
        assert!(capture.get(field).is_none(), "{field}");
    }
    let pos = &capture["parts"]["rider"]["position"];
    assert!((pos[1].as_f64().unwrap() - 12.).abs() < 1e-8);
    let win = cli(
        "replay_game",
        json!({"revision":2,"inputs":route["inputs"]}),
    );
    assert_eq!(win["ticks"], 123);
    assert_eq!(win["status"], "won");
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn gate_crossing_and_lift_catch_between_ticks() {
    let home = workspace();
    let play = |scene: &Value, ticks: u32| {
        let args = json!({"scene":scene,"inputs":[{"x":0,"y":0,"ticks":ticks}]});
        serde_json::from_str::<Value>(&run(&home, &["replay_game", "-"], &args.to_string()))
            .unwrap()
    };
    let mut scene: Value =
        serde_json::from_str(include_str!("../../examples/beacon-steps.json")).unwrap();
    scene["parts"]["gate"] =
        json!({"shape":"box","dimensions":[2,18,10],"position":[-72,0,5],"material":"sky"});
    scene["physics"]["bodies"]["gate"] = json!({"shape":"box","type":"kinematic"});
    scene["animation"] = json!({"duration":1,"tracks":[{"target":"parts.gate.position","keys":[{"time":0,"value":[-72,0,5]},{"time":1./120.,"value":[-52,0,5]},{"time":1./60.,"value":[-72,0,5]}]}]});
    for steps in [1, 4] {
        scene["physics"]["substeps"] = json!(steps);
        let hit = play(&scene, 1);
        let pip = &hit["characters"]["pip"];
        assert!(
            (hit["centersMm"]["pip"][0].as_f64().unwrap() + 48.).abs() < 1e-6,
            "{hit}"
        );
        assert!((pip["pushes"][0]["distanceMm"].as_f64().unwrap() - 12.).abs() < 1e-6);
        assert!(play(&scene, 2)["characters"]["pip"].get("pushes").is_none());
    }
    scene["parts"]["pip"]["position"] = json!([-60, 0, 13]);
    scene["parts"]["gate"]["dimensions"] = json!([20, 18, 2]);
    scene["parts"]["gate"]["position"] = json!([-60, 0, 2]);
    scene["animation"]["tracks"][0]["keys"] =
        json!([{"time":0,"value":[-60,0,2]},{"time":1./60.,"value":[-60,0,26]}]);
    let lifted = play(&scene, 1);
    assert_eq!(lifted["characters"]["pip"]["ground"], "gate", "{lifted}");
    assert!((lifted["centersMm"]["pip"][2].as_f64().unwrap() - 32.).abs() < 1e-6);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn gate_turn_checks_clearance_and_frictionless_slide() {
    for mesh in [false, true] {
        check_gate_turn(mesh);
    }
}
fn check_gate_turn(mesh: bool) {
    let home = workspace();
    let mut scene: Value =
        serde_json::from_str(include_str!("../../verification/swing-gate.json")).unwrap();
    if mesh {
        scene["physics"]["bodies"]["gate"]["contactSurface"] = json!("mesh");
    }
    for shape in ["cylinder", "box"] {
        scene["parts"]["pip"]["shape"] = json!(shape);
        scene["physics"]["bodies"]["pip"]["shape"] = json!(shape);
        if shape == "box" {
            scene["parts"]["pip"]["dimensions"] = json!([6, 3, 8]);
            scene["parts"]["pip"]["rotation"] = json!([0, 0, 30]);
        }
        for steps in [1, 4] {
            scene["physics"]["substeps"] = json!(steps);
            for degrees in [45, 90, -90, 360] {
                scene["animation"]["tracks"][0]["keys"][1]["value"][2] = json!(degrees);
                let args = json!({"scene":scene,"inputs":[{"x":0,"y":0,"ticks":1}]});
                let hit: Value =
                    serde_json::from_str(&run(&home, &["replay_game", "-"], &args.to_string()))
                        .unwrap();
                let pip = &hit["characters"]["pip"];
                assert_eq!(pip["ground"], "pier0");
                assert_eq!(pip["blocked"], degrees != 45, "{hit}");
                let p = &hit["centersMm"]["pip"];
                if degrees == 45 {
                    assert_eq!(p, &json!([-10., 0., 4.]));
                    continue;
                }
                assert_eq!(pip["pushes"][0]["source"], "gate");
                let (x, y) = (p[0].as_f64().unwrap(), p[1].as_f64().unwrap());
                let turn = (degrees as f64).to_radians();
                let (s, c) = turn.sin_cos();
                let extent = if shape == "box" {
                    let (a, b) = (turn - 30_f64.to_radians()).sin_cos();
                    3. * b.abs() + 1.5 * a.abs()
                } else {
                    let slide = 91_f64.sqrt() + 3. * (turn.abs() - 0.3_f64.acos());
                    assert!(
                        ((-x * s + y * c).abs() - slide).abs() < 0.002,
                        "{slide} {hit}"
                    );
                    2.
                };
                assert!((x * c + y * s + 1. + extent).abs() < 0.002, "{hit}");
            }
        }
        let mut trapped = scene.clone();
        trapped["parts"]["wall"] =
            json!({"shape":"box","position":[0,-5,5],"dimensions":[40,1,10],"material":"sky"});
        trapped["physics"]["bodies"]["wall"] = json!({"type":"fixed","shape":"box"});
        let args = json!({"scene":trapped,"inputs":[{"x":0,"y":0,"ticks":1}]});
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"replay_game","arguments":args}});
        let response: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
        assert_eq!(response["result"]["isError"], true, "{response}");
        assert!(
            response["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("trapped"),
            "{response}"
        );
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn push_threshold_observes_whole_tick_through_reset() {
    let home = workspace();
    let cli = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let mut scene: Value =
        serde_json::from_str(include_str!("../../verification/swing-gate.json")).unwrap();
    scene["physics"]["substeps"] = json!(4);
    scene["game"]["goal"] = json!(2);
    scene["game"]["rules"] = json!([
        {"on":{"type":"walkPush","entity":"pip","source":"gate","minDistanceMm":80},"actions":[{"type":"reset","target":"pip"}]},
        {"on":{"type":"walkPush","entity":"pip"},"actions":[{"type":"score","amount":1}]},
        {"on":{"type":"walkPush","entity":"pip","minDistanceMm":90},"actions":[{"type":"score","amount":1}]}
    ]);
    cli(
        "replace",
        json!({"base":1,"label":"Push","scene":scene,"select":[]}),
    );
    let stop = json!({"kind":"walkPush","entity":"pip","source":"gate","minDistanceMm":80});
    let sim = cli(
        "simulate",
        json!({"revision":2,"steps":3,"stride":3,"stop":stop}),
    );
    let hit = &sim["breakpoint"];
    assert_eq!(hit["tick"], 1);
    assert_eq!(hit["firstSubstep"], 1);
    assert_eq!(hit["lastSubstep"], 4);
    assert!(hit["distanceMm"].as_f64().unwrap() > 80.);
    assert!(hit["deltaMm"][1].as_f64().unwrap() < 25.);
    assert_eq!(sim["frames"][1]["step"], 1);
    let inputs = json!([{"ticks":3,"x":0,"y":0}]);
    let trace = cli(
        "replay_game",
        json!({"revision":2,"inputs":inputs,"trace":{"stride":3,"stop":stop}}),
    );
    assert_eq!(&trace["breakpoint"], hit);
    let rules: Vec<_> = trace["timeline"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["kind"] == "rule")
        .collect();
    assert_eq!(rules.len(), 2);
    assert_eq!(rules[0]["push"], rules[1]["push"]);
    assert_eq!(rules[0]["push"]["distanceMm"], hit["distanceMm"]);
    let end = cli("replay_game", json!({"revision":2,"inputs":inputs}));
    assert_eq!(end["ticks"], 3);
    assert_eq!(end["score"], 1);
    assert_eq!(end["centersMm"]["pip"], json!([-10., 0., 4.]));
    assert!(end["characters"]["pip"].get("pushes").is_none());
    for invalid in [
        json!({"entity":"gate"}),
        json!({"source":"pier0"}),
        json!({"source":"pip"}),
        json!({"source":null}),
        json!({"minDistanceMm":-1}),
        json!({"distance":0}),
    ] {
        let mut query = stop.clone();
        query
            .as_object_mut()
            .unwrap()
            .extend(invalid.as_object().unwrap().clone());
        let args = json!({"revision":2,"inputs":inputs,"trace":{"stop":query}});
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"replay_game","arguments":args}});
        let response: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
        assert_eq!(response["result"]["isError"], true, "{response}");
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn moving_mesh_preserves_offset_and_floor_under_overhang() {
    let home = workspace();
    let mut scene: Value =
        serde_json::from_str(include_str!("../../examples/skywell.json")).unwrap();
    // Both decks are beyond the proxy because the asset shares a reference
    // frame with other parts. A top-down cast must ignore the upper deck.
    scene["assets"]["bridge"] = json!({
        "reference":{"min":[-10,-10,0],"extent":[20,20,20]},
        "positions":[100,-10,0,120,-10,0,120,10,0,100,10,0,
                     100,-10,20,120,-10,20,120,10,20,100,10,20],
        "indices":[0,1,2,0,2,3,4,5,6,4,6,7]
    });
    scene["parts"]["deck"]["position"] = json!([0, 0, 10]);
    scene["parts"]["deck"]["dimensions"] = json!([20, 20, 20]);
    scene["physics"]["bodies"]["deck"]["type"] = json!("kinematic");
    scene["animation"] = json!({"duration":1,"loop":false,"tracks":[{
        "target":"parts.deck.position",
        "keys":[{"time":0,"value":[0,0,10]},{"time":1,"value":[0,30,16]}]
    }]});
    for (z, triangle) in [(5, 0), (25, 2)] {
        scene["parts"]["pip"]["position"] = json!([110, 0, z]);
        let args = json!({"scene":scene,"inputs":[{"x":0,"y":0,"ticks":60}]});
        let result: Value =
            serde_json::from_str(&run(&home, &["replay_game", "-"], &args.to_string())).unwrap();
        assert_eq!(
            result["characters"]["pip"]["groundTriangle"], triangle,
            "{result}"
        );
        for (i, expected) in [110., 30., z as f64 + 6.].into_iter().enumerate() {
            assert!(
                (result["centersMm"]["pip"][i].as_f64().unwrap() - expected).abs() < 1e-7,
                "{result}"
            );
        }
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn driven_contacts_match_linear_and_angular_impact_equations() {
    for mesh in [false, true] {
        check_paddle(mesh);
    }
}
fn check_paddle(mesh: bool) {
    let home = workspace();
    let mut scene: Value =
        serde_json::from_str(include_str!("../../verification/paddle.json")).unwrap();
    if mesh {
        scene["physics"]["bodies"]["gate"]["contactSurface"] = json!("mesh");
    }
    let trace = |scene: &Value| {
        let args = json!({"scene":scene,"inputs":[{"x":0,"y":0,"ticks":1}],
            "trace":{"watch":["pip","gate"],"stride":1,"impactLog":{"limit":5}}});
        serde_json::from_str::<Value>(&run(&home, &["replay_game", "-"], &args.to_string()))
            .unwrap()
    };
    let close = |v: &Value, expected: f64| {
        assert!(
            (v.as_f64().unwrap() - expected).abs() < 1e-7,
            "{v} vs {expected}"
        )
    };
    // 5 mm gap, paddle moving at 1000 mm/s. At perfect restitution
    // the marble leaves at twice that speed with 15 ms still to travel.
    for steps in [1, 3, 8] {
        scene["physics"]["substeps"] = json!(steps);
        let out = trace(&scene);
        let hit = &out["impactLog"]["events"][0];
        close(&hit["seconds"], 0.005);
        close(&hit["fraction"], 0.25);
        close(&hit["normalImpulseKgMmS"], 2000.);
        close(&out["samples"][1]["objects"]["pip"]["matrix"][12], 38.);
        close(&out["samples"][1]["objects"]["gate"]["matrix"][12], 0.);
    }
    // Distance to the rotating center plane is 8 cos(theta).
    // First contact at 3 mm gives a perpendicular lever arm sqrt(55).
    scene["physics"]["substeps"] = json!(1);
    for degrees in [90., 360.] {
        scene["animation"]["tracks"][0] = json!({"target":"parts.gate.rotation","keys":[
            {"time":0,"value":[0,0,0]},{"time":0.02,"value":[0,0,degrees]}]});
        let out = trace(&scene);
        let hit = &out["impactLog"]["events"][0];
        let omega = f64::to_radians(degrees) / 0.02;
        close(&hit["seconds"], (3_f64 / 8.).acos() / omega);
        close(&hit["closingMmS"], 55_f64.sqrt() * omega);
        close(&hit["normalImpulseKgMmS"], 2. * 55_f64.sqrt() * omega);
    }
    std::fs::remove_dir_all(home).unwrap();
}

#[test]
fn porter_rides_then_pushes_and_can_release_the_crate() {
    let home = workspace();
    let mut scene: Value =
        serde_json::from_str(include_str!("../../examples/porter.json")).unwrap();
    let replay: Value =
        serde_json::from_str(include_str!("../../examples/replays/porter.json")).unwrap();
    let play = |args: Value| {
        serde_json::from_str::<Value>(&run(&home, &["replay_game", "-"], &args.to_string()))
            .unwrap()
    };
    let win = play(json!({"scene":scene,"inputs":replay["inputs"]}));
    assert_eq!(win["status"], "won");
    assert_eq!(win["ticks"], 201);
    assert_eq!(win["centersMm"]["crate"][0], 43.5);
    // With friction removed the released crate must coast at
    // the motor speed. A centered, inelastic hit gives impulse m * v.
    scene["physics"]["bodies"]["deck"]["friction"] = json!(0);
    scene["physics"]["bodies"]["crate"]["friction"] = json!(0);
    for mass in [1., 3., 8.] {
        scene["physics"]["bodies"]["crate"]["mass"] = json!(mass);
        let out = play(
            json!({"scene":scene,"inputs":[{"ticks":50,"x":0,"y":0},{"ticks":38,"x":1,"y":0},{"ticks":20,"x":0,"y":0}],
            "trace":{"watch":["tug","crate"],"stride":1,"impactLog":{"pair":["crate","tug"],"limit":5}}}),
        );
        let frames = &out["samples"];
        let x = |tick: usize, id: &str| frames[tick]["objects"][id]["matrix"][12].as_f64().unwrap();
        assert_eq!(x(50, "tug"), -46.);
        assert_eq!(x(88, "crate"), -13.);
        assert!((x(108, "crate") + 3.).abs() < 1e-8);
        assert_eq!(x(108, "tug"), -27.);
        let log = &out["impactLog"];
        assert_eq!(log["total"], 1);
        let hit = &log["events"][0];
        assert_eq!(hit["tick"], 88);
        assert!((hit["normalImpulseKgMmS"].as_f64().unwrap() - mass * 50.).abs() < 1e-8);
    }
    std::fs::remove_dir_all(home).unwrap();
}

#[test]
fn walker_motor_accelerates_and_exchanges_momentum() {
    let home = workspace();
    let mut scene: Value =
        serde_json::from_str(include_str!("../../examples/porter.json")).unwrap();
    let bodies = &mut scene["physics"]["bodies"];
    bodies["tug"]["walk"]["motor"] = json!({"massKg":2,"maxForceN":2});
    for body in ["deck", "crate", "tug"] {
        bodies[body]["friction"] = json!(0);
    }
    let close = |v: f64, expected: f64| assert!((v - expected).abs() < 1e-7, "{v} vs {expected}");
    // 2 N / 2 kg for 10 ms gives 10 mm/s per tick. After 40 ticks
    // of input, the walker reaches the crate at its 50 mm/s limit.
    for mass in [1., 3., 8.] {
        for e in [0., 0.5, 1.] {
            let b = &mut scene["physics"]["bodies"];
            b["crate"]["mass"] = json!(mass);
            for body in ["crate", "tug"] {
                b[body]["restitution"] = json!(e);
            }
            let args = json!({"scene":scene,"inputs":[{"ticks":50,"x":0,"y":0},{"ticks":40,"x":1,"y":0},{"ticks":1,"x":0,"y":0}],
                "trace":{"watch":["tug","crate"],"sampleTicks":[50,51,89,90,91],"impactLog":{"pair":["tug","crate"],"limit":2}}});
            let out: Value =
                serde_json::from_str(&run(&home, &["replay_game", "-"], &args.to_string()))
                    .unwrap();
            let frames = &out["samples"].as_array().unwrap()[1..]; // skip spawn
            let speed = |i: usize| {
                frames[i]["characters"]["tug"]["motorVelocityMmS"][0]
                    .as_f64()
                    .unwrap()
            };
            let x = |i: usize, id: &str| frames[i]["objects"][id]["matrix"][12].as_f64().unwrap();
            close(speed(0), 0.);
            close(speed(1), 10.);
            close(speed(2), 50.);
            let hit = &out["impactLog"]["events"][0];
            assert_eq!(hit["tick"], 90);
            let impulse = (1. + e) * 50. / (0.5 + 1. / mass);
            close(hit["normalImpulseKgMmS"].as_f64().unwrap(), impulse);
            let crate_speed = (x(4, "crate") - x(3, "crate")) / 0.01;
            close(speed(3), 50. - impulse / 2.);
            close(mass * crate_speed + 2. * speed(3), 100.);
            close(crate_speed - speed(3), e * 50.);
            if mass == 8. && e == 1. {
                close(speed(4), -20.);
                close(x(4, "tug") - x(3, "tug"), -0.2);
            }
        }
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn sustained_push_shares_acceleration_and_stops_at_a_wall() {
    let home = workspace();
    let mut scene: Value =
        serde_json::from_str(include_str!("../../examples/porter.json")).unwrap();
    scene["physics"]["bodies"]["tug"]["walk"]["motor"] = json!({"massKg":2,"maxForceN":2});
    let trace = |scene: &Value, ticks: u32, watch: &[u32]| {
        let args = json!({"scene":scene,"inputs":[{"ticks":50,"x":0,"y":0},{"ticks":ticks,"x":1,"y":0}],
        "trace":{"watch":["tug","crate"],"sampleTicks":watch}});
        serde_json::from_str::<Value>(&run(&home, &["replay_game", "-"], &args.to_string()))
            .unwrap()
    };
    let x = |frame: &Value, id: &str| frame["objects"][id]["matrix"][12].as_f64().unwrap();
    let speed = |frame: &Value| {
        frame["characters"]["tug"]["motorVelocityMmS"][0]
            .as_f64()
            .unwrap()
    };
    let close = |a: f64, b: f64| assert!((a - b).abs() < 1e-7, "{a} vs {b}");
    // Keep applying force well after docking. No game rule may freeze the bodies.
    scene["game"]["rules"] = json!([]);
    let held = trace(&scene, 300, &[207, 210, 260, 350]);
    for frame in &held["samples"].as_array().unwrap()[1..] {
        close(x(frame, "crate"), 43.5);
        close(x(frame, "tug"), 29.5);
        close(speed(frame), 0.);
    }
    // During sustained frictionless contact the 2 N drive accelerates the
    // combined 5 kg by 400 mm/s². Each 10 ms tick adds 4 mm/s.
    for body in ["deck", "crate"] {
        scene["physics"]["bodies"][body]["friction"] = json!(0);
    }
    for substeps in [1, 2, 4, 8] {
        scene["physics"]["substeps"] = json!(substeps);
        let out = trace(&scene, 46, &[91, 92, 93, 94, 95, 96]);
        let frames = &out["samples"].as_array().unwrap()[1..];
        assert_eq!(frames.len(), 6);
        for f in frames {
            close(x(f, "crate") - x(f, "tug"), 14.);
        }
        for pair in frames.windows(2) {
            close(speed(&pair[1]) - speed(&pair[0]), 4.);
        }
        for triple in frames.windows(3) {
            close(
                x(&triple[2], "crate") - 2. * x(&triple[1], "crate") + x(&triple[0], "crate"),
                0.04,
            );
        }
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn discover_authored_parts_and_materials() {
    let home = workspace();
    let cli = |cmd: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[cmd, "-"], &args.to_string())).unwrap()
    };
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/beacon-steps.json")).unwrap();
    cli(
        "replace",
        json!({"base":1,"label":"Walk","scene":scene,"select":[]}),
    );
    let hood = cli("inspect", json!({"find":"HOOD"}));
    assert_eq!(
        hood,
        json!({"revision":2,"total":1,"parts":{"hood":{"material":"coral","parent":"pip","shape":"sphere"}},"materials":{"coral":{"partCount":2,"kind":"matte","color":"#ff6547","roughness":0.32}}})
    );
    assert_eq!(
        cli("inspect", json!({"find":"#ff6547"}))["materials"],
        hood["materials"]
    );
    assert_eq!(cli("inspect", json!({"find":"coral"}))["total"], 3);
    let first = cli("inspect", json!({"find":"sphere"}));
    assert_eq!(first["next"], 12);
    assert_eq!(first["total"], 14);
    let second = cli("inspect", json!({"find":"sphere","offset":first["next"]}));
    assert_eq!(second["parts"].as_object().unwrap().len(), 2);
    assert!(second.get("next").is_none());
    for key in second["parts"].as_object().unwrap().keys() {
        assert!(first["parts"].get(key).is_none());
    }
    let scene: Value = serde_json::from_str(include_str!("../../examples/allegra.json")).unwrap();
    cli(
        "replace",
        json!({"base":2,"label":"Ring","scene":scene,"select":[]}),
    );
    let mut stone = cli("inspect", json!({"find":"glass"}))["materials"]["stone"].clone();
    assert_eq!(
        stone.as_object_mut().unwrap().remove("partCount"),
        Some(json!(0))
    );
    assert_eq!(stone, scene["materials"]["stone"]);
    assert_eq!(cli("inspect", json!({"find":"hood"}))["total"], 0);
    assert_eq!(cli("inspect", json!({"find":"hood","revision":2})), hood);
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/prism-lock.json")).unwrap();
    cli(
        "replace",
        json!({"base":3,"label":"Lock","scene":scene,"select":[]}),
    );
    let found = cli("inspect", json!({"find":"CoRaL"}));
    assert_eq!(found["instances"]["coral"], scene["instances"]["coral"]);
    assert_eq!(found["materials"]["coral"]["kind"], "matte");
    let lane = cli("inspect", json!({"find":"lane","offset":8}));
    assert_eq!(lane["total"], 10);
    assert_eq!(lane["instances"].as_object().unwrap().len(), 2);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn edit_restore_and_replace_deliver_the_saved_revision() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let deliver = json!({"width":64,"height":64,"samples":1});
    let check = |receipt: Value, revision: u64, expected_scene: &Value, fields: Option<Value>| {
        let gallery = call("renders", json!({}));
        assert_eq!(gallery.as_array().unwrap().len(), 1);
        let shot = &gallery[0];
        assert_eq!(shot["revision"], revision);
        let dir = Path::new(shot["png"].as_str().unwrap()).parent().unwrap();
        let mut expected = json!({
            "revision":revision, "manifest":dir.join("delivery.json"),"verifiedSha256":true, "renderId":shot["id"],"besideManifest":["model.glb","render.png","scene.json"]
        });
        if let Some(fields) = fields {
            expected["fields"] = fields;
        }
        assert_eq!(receipt, expected);
        let read = |name: &str| -> Value {
            serde_json::from_slice(&fs::read(dir.join(name)).unwrap()).unwrap()
        };
        assert_eq!(read("delivery.json")["revision"], revision);
        let saved = call("inspect", json!({}));
        assert_eq!(saved["revision"], revision);
        assert_eq!(&saved["scene"], expected_scene);
        assert_eq!(read("scene.json"), saved["scene"]);

        let mut request = deliver.clone();
        request["revision"] = json!(revision);
        request["bundle"] = json!(true);
        let bundle = call("render", request);
        let reference = Path::new(bundle["manifest"].as_str().unwrap())
            .parent()
            .unwrap();
        assert_ne!(dir, reference);
        for name in ["render.png", "model.glb"] {
            assert_eq!(
                fs::read(dir.join(name)).unwrap(),
                fs::read(reference.join(name)).unwrap(),
                "{name} at revision {revision}"
            );
        }
    };

    let original = call("inspect", json!({}))["scene"].clone();
    let mut edited = original.clone();
    edited["materials"]["shell"]["color"] = json!("#123456");
    let edit = call(
        "edit",
        json!({"base":1,"label":"Recolor","deliver":deliver,
            "changes":{"materials":{"shell":{"color":"#123456"}}}}),
    );
    let mut edit = edit;
    assert_eq!(
        edit.as_object_mut().unwrap().remove("verifiedChanges"),
        Some(json!({"/materials/shell/color":[original["materials"]["shell"]["color"],"#123456"]}))
    );
    check(edit, 2, &edited, None);
    let undo = call(
        "restore",
        json!({"base":2,"revision":1,"label":"Undo","deliver":deliver,"select":[]}),
    );
    check(undo, 3, &original, Some(json!({})));

    let scene: Value = serde_json::from_str(include_str!("../../examples/animation.json")).unwrap();
    let replace = call(
        "replace",
        json!({"base":3,"label":"Vane","scene":scene,"deliver":deliver,"select":["/name"]}),
    );
    check(
        replace,
        4,
        &scene,
        Some(json!({"/name":{"value":scene["name"]}})),
    );
    fs::remove_dir_all(home).unwrap();
}

fn preview_call(home: &Path, name: &str, args: Value) -> Value {
    serde_json::from_str(&run(home, &[name, "-"], &args.to_string())).unwrap()
}

fn selected_preview(home: &Path) -> Value {
    let result = preview_call(
        home,
        "render",
        json!({"revision":1,"width":96,"height":80,"samples":4,"sampleSeed":9,
            "inline":false,"changes":{"exposure":-1},
            "variants":[{},{"materials":{"shell":{"color":"#127c83"}}}]}),
    );
    let shot = &result["shots"][1];
    let gallery = preview_call(home, "renders", json!({"includeScene":true}));
    let picked = gallery
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["id"] == shot["renderId"])
        .unwrap();
    assert_eq!(picked["revision"], 1);
    assert_eq!(picked["png"], shot["png"]);
    assert_eq!(picked["scene"]["exposure"], -1);
    assert_eq!(picked["scene"]["materials"]["shell"]["color"], "#127c83");
    picked.clone()
}

#[test]
fn product_only_delivery_reuses_pixels_and_keeps_the_editable_source() {
    let home = workspace();
    let picked = selected_preview(&home);
    let product = json!({"review":true,"heightMm":100,"turntableSeconds":4});
    let receipt = preview_call(
        &home,
        "replace",
        json!({
            "base":1,"label":"Interactive review","scene":{"renderId":picked["id"]},
            "deliver":{"product":product}
        }),
    );
    assert_eq!(receipt["reusedRenderId"], picked["id"]);
    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(manifest["request"]["product"], product);
    assert_eq!(manifest["product"]["heightMm"], 100);
    assert_eq!(receipt["verifiedSha256"], true);
    assert_eq!(receipt["besideManifest"][3], "review.html");
    check_product_review(&receipt, &path.with_file_name("model.glb"));
    assert_eq!(
        fs::read(path.with_file_name("render.png")).unwrap(),
        fs::read(picked["png"].as_str().unwrap()).unwrap()
    );
    let editable: Value =
        serde_json::from_slice(&fs::read(path.with_file_name("scene.json")).unwrap()).unwrap();
    assert_eq!(editable, picked["scene"]);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn promote_preview_delivers_selected_variant_and_supports_undo() {
    let home = workspace();
    let call = |name, args| preview_call(&home, name, args);
    let original = call("inspect", json!({}));
    let picked = selected_preview(&home);
    let png = fs::read(picked["png"].as_str().unwrap()).unwrap();
    let receipt = call(
        "replace",
        json!({"base":1,"label":"picked","scene":{"renderId":picked["id"]},"deliver":{}}),
    );
    assert_eq!(receipt["revision"], 2);
    assert_ne!(receipt["renderId"], picked["id"]);
    assert_eq!(call("history", json!({}))[0]["label"], "picked");
    let saved = call("inspect", json!({}));
    assert_eq!(saved["revision"], 2);
    assert_eq!(saved["scene"], picked["scene"]);

    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let dir = path.parent().unwrap();
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(manifest["revision"], 2);
    assert_eq!(manifest["reusedRenderId"], picked["id"]);
    let gallery = call("renders", json!({"includeScene":true}));
    assert_eq!(gallery.as_array().unwrap().len(), 1);
    assert_eq!(gallery[0]["revision"], 2);
    assert_eq!(gallery[0]["id"], receipt["renderId"]);
    assert_eq!(gallery[0]["scene"], picked["scene"]);
    assert_eq!(gallery[0]["png"], json!(dir.join("render.png")));
    assert_eq!(fs::read(dir.join("render.png")).unwrap(), png);
    let editable: Value =
        serde_json::from_slice(&fs::read(dir.join("scene.json")).unwrap()).unwrap();
    assert_eq!(editable, picked["scene"]);
    let export = call("export_glb", json!({"revision":2}));
    assert_eq!(
        fs::read(dir.join("model.glb")).unwrap(),
        fs::read(export["asset"].as_str().unwrap()).unwrap()
    );
    let replay = call("render", manifest["request"].clone());
    assert_eq!(fs::read(replay["png"].as_str().unwrap()).unwrap(), png);

    let undo = call("restore", json!({"base":2,"revision":1,"label":"Undo"}));
    assert_eq!(undo["revision"], 3);
    assert_eq!(call("inspect", json!({}))["scene"], original["scene"]);
    assert_eq!(fs::read(picked["png"].as_str().unwrap()).unwrap(), png);
    fs::remove_dir_all(home).unwrap();
}

fn reject_preview(home: &Path, base: u64, scene: Value) {
    let saved = preview_call(home, "inspect", json!({}));
    assert_eq!(saved["revision"], base);
    let history = preview_call(home, "history", json!({}));
    let args = json!({"base":base,"label":"picked","scene":scene,"deliver":{}});
    let results = mcp_results(home, &[], vec![mcp_call("replace", args)]);
    assert_eq!(results[0]["isError"], true, "{scene}");
    assert_eq!(preview_call(home, "inspect", json!({})), saved);
    assert_eq!(preview_call(home, "history", json!({})), history);
}

#[test]
fn promote_preview_rejects_paths_mixed_fields_and_wrong_base() {
    let home = workspace();
    let picked = selected_preview(&home);
    let id = picked["id"].as_str().unwrap();
    reject_preview(&home, 1, json!({"renderId":format!("../renders/{id}")}));
    reject_preview(&home, 1, json!({"renderId":id,"exposure":2}));

    preview_call(
        &home,
        "edit",
        json!({"base":1,"label":"Rename","changes":{"name":"Saved"}}),
    );
    reject_preview(&home, 2, json!({"renderId":id}));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn promote_preview_rejects_damaged_png_without_committing() {
    let home = workspace();
    let picked = selected_preview(&home);
    let path = picked["png"].as_str().unwrap();
    let png = fs::read(path).unwrap();
    fs::write(path, &png[..png.len() / 2]).unwrap();
    reject_preview(&home, 1, json!({"renderId":picked["id"]}));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn explicit_non_inline_save_keeps_preview_and_settings() {
    let home = workspace();
    let picked = selected_preview(&home);
    let receipt = preview_call(
        &home,
        "replace",
        json!({
            "base":1,"label":"Pick","scene":{"renderId":picked["id"]},"deliver":{"inline":false}
        }),
    );
    assert_eq!(receipt["reusedRenderId"], picked["id"]);
    let saved = preview_call(
        &home,
        "edit",
        json!({
            "base":2,"label":"Adjust","changes":{"name":"Adjusted"},
            "deliver":{"inline":false,"width":64,"height":64,"samples":1}
        }),
    );
    let undo = preview_call(
        &home,
        "restore",
        json!({
            "base":3,"label":"Undo","revision":2,"deliver":{"settingsFrom":3,"inline":false}
        }),
    );
    for result in [saved, undo] {
        assert_eq!(result["verifiedSha256"], true);
        let manifest: Value =
            serde_json::from_slice(&fs::read(result["manifest"].as_str().unwrap()).unwrap())
                .unwrap();
        assert!(manifest["request"].get("inline").is_none());
        assert_eq!(manifest["request"]["width"], 64);
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn invalid_delivery_and_stale_base_publish_nothing_and_keep_history() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let original = call("inspect", json!({}));
    call(
        "edit",
        json!({"base":1,"label":"Rename","changes":{"name":"Saved"}}),
    );
    let saved = call("inspect", json!({}));
    let history = call("history", json!({}));
    let deliver = json!({"width":64,"height":64,"samples":1});
    for (name, mut args) in [
        ("edit", json!({"changes":{"name":"Rejected"}})),
        ("replace", json!({"scene":original["scene"]})),
        ("restore", json!({"revision":1})),
    ] {
        args["base"] = json!(2);
        args["label"] = json!("Rejected");
        let mut requests = Vec::new();
        for (key, value) in [
            ("width", json!(0)),
            ("height", json!(0)),
            ("samples", json!(0)),
            ("changes", json!({"name":"Preview"})),
            ("revision", json!(1)),
            ("bundle", json!(true)),
            ("ground", json!({"planeZ":0})),
            ("motion", json!({"fps":30})),
            ("motion", json!({"steps":3})),
            ("motion", json!({"fps":241})),
            ("meters", json!([{}])),
            ("inline", json!(true)),
            ("inline", json!("false")),
            ("inline", Value::Null),
            ("exposure", json!(1)),
            ("unknown", json!(true)),
        ] {
            args["deliver"] = deliver.clone();
            args["deliver"][key] = value;
            requests.push(mcp_call(name, args.clone()));
        }
        for bad in [json!(null), json!(true)] {
            args["deliver"] = bad;
            requests.push(mcp_call(name, args.clone()));
        }
        let results = mcp_results(&home, &[], requests.clone());
        for (request, result) in requests.iter().zip(results) {
            assert_eq!(result["isError"], true, "{request}");
        }
        args["base"] = json!(1);
        args["deliver"] = deliver.clone();
        let stale = &mcp_results(&home, &[], vec![mcp_call(name, args)])[0];
        assert_eq!(stale["isError"], true, "{name}");
        assert!(
            stale["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("conflict"),
            "{stale}"
        );
        assert_eq!(call("inspect", json!({})), saved);
        assert_eq!(call("history", json!({})), history);
        for entry in fs::read_dir(&home).unwrap() {
            let path = entry.unwrap().path();
            if path != home.join("studio.sqlite") {
                assert!(
                    path.is_dir() && fs::read_dir(&path).unwrap().next().is_none(),
                    "Unexpected output after rejected {name}: {path:?}"
                );
            }
        }
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn bundle_keeps_authored_animation_and_pins_the_pose() {
    use sha2::{Digest, Sha256};
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let source: Value =
        serde_json::from_str(include_str!("../../examples/animation.json")).unwrap();
    call(
        "replace",
        json!({"base":1,"label":"Vane","scene":source,"select":[]}),
    );
    call(
        "edit",
        json!({"base":2,"label":"New title","changes":{"name":"Updated"}}),
    );
    let mut request = json!({"revision":2,"time":1.25,"width":80,"height":64,"samples":2,
        "bundle":true,"changes":{"exposure":0.7}});
    let receipt = call("render", request.clone());
    assert_eq!(receipt["revision"], 2);
    assert!(receipt.get("png").is_none());
    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let dir = path.parent().unwrap();
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let mut expected = source.clone();
    expected["exposure"] = json!(0.7);
    let editable: Value =
        serde_json::from_slice(&fs::read(dir.join("scene.json")).unwrap()).unwrap();
    assert_eq!(editable, expected);
    assert_eq!(manifest["request"]["time"], 1.25);
    for field in ["revision", "bundle", "changes", "inline"] {
        assert!(manifest["request"].get(field).is_none());
    }
    for name in ["scene.json", "render.png", "model.glb"] {
        let data = fs::read(dir.join(name)).unwrap();
        assert_eq!(
            manifest["sha256"][name],
            format!("{:x}", Sha256::digest(&data))
        );
    }
    let mut animated = request.clone();
    animated["motion"] = json!({"fps":24});
    let motion = call("render", animated);
    let animation = call(
        "export_glb",
        json!({"revision":2,"motion":{"fps":24},"changes":{"exposure":0.7}}),
    );
    let path = Path::new(motion["manifest"].as_str().unwrap());
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(manifest["request"]["motion"]["fps"], 24);
    let motion_dir = path.parent().unwrap();
    assert_eq!(
        fs::read(motion_dir.join("model.glb")).unwrap(),
        fs::read(animation["asset"].as_str().unwrap()).unwrap()
    );
    for name in ["render.png", "scene.json"] {
        assert_eq!(
            fs::read(dir.join(name)).unwrap(),
            fs::read(motion_dir.join(name)).unwrap()
        );
    }
    let saved = call(
        "edit",
        json!({"base":3,"label":"Animated","changes":{"name":source["name"],"exposure":0.7},"select":[],"deliver":{"width":80,"height":64,"samples":2,"time":1.25,"motion":{"fps":24}}}),
    );
    assert_eq!(saved["revision"], 4);
    assert_eq!(saved["verifiedSha256"], true);
    let saved_dir = Path::new(saved["manifest"].as_str().unwrap())
        .parent()
        .unwrap();
    for name in ["render.png", "model.glb"] {
        assert_eq!(
            fs::read(saved_dir.join(name)).unwrap(),
            fs::read(motion_dir.join(name)).unwrap()
        );
    }
    request["bundle"] = json!(false);
    let shot = call("render", request);
    let model = call("export_glb", json!({"revision":2,"time":1.25}));
    for (name, path) in [("render.png", &shot["png"]), ("model.glb", &model["asset"])] {
        assert_eq!(
            fs::read(dir.join(name)).unwrap(),
            fs::read(path.as_str().unwrap()).unwrap()
        );
    }
    assert_eq!(call("inspect", json!({"revision":2}))["scene"], source);
    assert_eq!(call("inspect", json!({"select":[]}))["revision"], 4);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn bundle_mcp_images_are_opt_in_and_bad_options_publish_nothing() {
    let home = workspace();
    let mcp = |args: Value| {
        let line = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"render","arguments":args}});
        let result: Value = serde_json::from_str(&run(&home, &[], &line.to_string())).unwrap();
        result["result"].clone()
    };
    for bad in [
        json!({"bundle":"true"}),
        json!({"inline":0}),
        json!({"bundle":true,"samples":0}),
    ] {
        assert_eq!(mcp(bad)["isError"], true);
    }
    assert!(!home.join("renders").exists());
    for (bundle, inline, images) in [
        (true, None, 0),
        (true, Some(true), 1),
        (false, Some(false), 0),
    ] {
        let mut args = json!({"bundle":bundle,"samples":1,"width":64,"height":64});
        if let Some(show) = inline {
            args["inline"] = json!(show);
        }
        let result = mcp(args);
        assert_ne!(result["isError"], true);
        assert_eq!(result["content"].as_array().unwrap().len(), 1 + images);
        let receipt: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(receipt.get("manifest").is_some(), bundle);
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn metered_bundle_replays_with_fixed_exposure_without_changing_source() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let original = call("inspect", json!({}));
    let shot = call(
        "render",
        json!({"revision":1,"bundle":true,"changes":{"exposure":-7.},
        "width":96,"height":80,"sampler":"progressive","denoise":"guided","toneMapping":"filmic","samples":4,
        "autoExposure":{"objects":["shade"],"targetLuma":165}}),
    );
    let file = Path::new(shot["manifest"].as_str().unwrap());
    let dir = file.parent().unwrap();
    let manifest: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    let selected = &manifest["metering"];
    assert_eq!(selected["initial"], -7.);
    assert!(
        selected["metrics"]["meanLuma"].as_f64().unwrap()
            > selected["baseline"]["meanLuma"].as_f64().unwrap()
    );
    assert_eq!(manifest["request"]["exposure"], selected["exposure"]);
    assert!(manifest["request"].get("autoExposure").is_none());
    let gallery = call("renders", json!({"includeScene":true}));
    assert_eq!(gallery[0]["scene"]["exposure"], selected["exposure"]);
    assert_eq!(gallery[0]["metering"], *selected);
    assert_eq!(call("inspect", json!({})), original);
    let editable: Value =
        serde_json::from_slice(&fs::read(dir.join("scene.json")).unwrap()).unwrap();
    assert_eq!(editable["exposure"], -7.);
    call(
        "replace",
        json!({"base":1,"label":"Reopen","scene":editable}),
    );
    let replay = call("render", manifest["request"].clone());
    assert_eq!(
        fs::read(dir.join("render.png")).unwrap(),
        fs::read(replay["png"].as_str().unwrap()).unwrap()
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn invalid_meter_requests_leave_no_artifacts() {
    let home = workspace();
    for mut args in [
        json!({"meters":[]}),
        json!({"meters":[{},{},{},{},{},{},{},{},{}]}),
        json!({"meters":[{},false]}),
        json!({"meters":[{},{"objects":["missing"]}]}),
        json!({"meters":[{}],"bundle":true}),
        json!({"meters":[{}],"inline":true}),
        json!({"meters":[{}],"autoExposure":true}),
        json!({"meters":[{}],"exposure":1}),
        json!({"autoExposure":true,"exposure":1}),
        json!({"autoExposure":null}),
        json!({"exposure":9}),
        json!({"autoExposure":{"targetLuma":256}}),
        json!({"autoExposure":{"objects":["missing"]}}),
        json!({"autoExposure":{"objects":[]}}),
        json!({"autoExposure":{"object":"shade"}}),
        json!({"autoExposure":{"region":{"x":0,"y":0,"width":0.001,"height":0.001}}}),
    ] {
        args["width"] = json!(64);
        args["height"] = json!(64);
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"render","arguments":args}});
        let reply: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
        assert_eq!(reply["result"]["isError"], true, "{args}");
    }
    assert!(!home.join("renders").exists());
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn study_shares_radiance_and_matches_independent_gallery_shots() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let original = call("inspect", json!({}));
    let meters = json!([{},{"objects":"auto"},{"objects":["shade"],"targetLuma":175},
        {"region":{"x":0.25,"y":0.25,"width":0.5,"height":0.5},"targetLuma":100}]);
    let base = json!({"width":96,"height":80,"samples":16,"sampler":"progressive","adaptive":true,
        "denoise":"guided","toneMapping":"filmic","changes":{"exposure":-3.}});
    let mut study = base.clone();
    study["meters"] = meters.clone();
    let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"render","arguments":study}});
    let reply: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
    let content = reply["result"]["content"].as_array().unwrap();
    assert_eq!(content.len(), 1);
    let result: Value = serde_json::from_str(content[0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(result["nativeTraces"], 1);
    assert_eq!(result["shots"].as_array().unwrap().len(), 4);
    let gallery = call("renders", json!({"includeScene":true}));
    assert_eq!(gallery.as_array().unwrap().len(), 4);
    for (i, input) in meters.as_array().unwrap().iter().enumerate() {
        let shot = &result["shots"][i];
        let saved = gallery
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == shot["renderId"])
            .unwrap();
        assert_eq!(saved["scene"]["exposure"], shot["changes"]["exposure"]);
        assert_eq!(shot["metering"]["initial"], -3.);
        let mut args = base.clone();
        args["autoExposure"] = input.clone();
        let single = call("render", args);
        assert_eq!(single["metering"], shot["metering"]);
        assert_eq!(single["metrics"], saved["metrics"]);
        assert_eq!(
            fs::read(shot["png"].as_str().unwrap()).unwrap(),
            fs::read(single["png"].as_str().unwrap()).unwrap()
        );
    }
    assert_eq!(original, call("inspect", json!({})));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn render_variants_share_one_bvh_and_match_standalone_shots() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let original = call("inspect", json!({}));
    let variants = [
        json!({"materials":{"shell":{"color":"#127c83"}}}),
        json!({"materials":{"shell":{"grain":{"scale":3,"pigment":0.8,"bump":0.4}}}}),
        json!({"lights":{"key":{"power":400}}}),
        json!({}),
    ];
    let base = json!({"width":96,"height":80,"samples":4,"sampleSeed":9,
        "changes":{"exposure":-1,"materials":{"shell":{"roughness":0.6}}}});
    let mut args = base.clone();
    args["variants"] = json!(variants);
    args["inline"] = json!(false);
    let replies = mcp_results(&home, &[], vec![mcp_call("render", args)]);
    let result = mcp_payload(&replies[0]);
    assert_eq!(result["revision"], original["revision"]);
    assert_eq!(result["nativeTraces"], variants.len());
    assert_eq!(result["bvhBuilds"], 1);
    let shots = result["shots"].as_array().unwrap();
    assert_eq!(shots.len(), variants.len());
    let sheet = fs::read(result["png"].as_str().unwrap()).unwrap();
    let mut reader = png::Decoder::new(sheet.as_slice()).read_info().unwrap();
    let mut pixels = vec![0; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut pixels).unwrap();
    assert!(frame.width * frame.height > 96 * 80);

    let gallery = call("renders", json!({"includeScene":true}));
    assert_eq!(gallery.as_array().unwrap().len(), variants.len());
    for (shot, variant) in shots.iter().zip(variants) {
        let saved = gallery
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["id"] == shot["renderId"])
            .unwrap();
        assert_eq!(saved["png"], shot["png"]);
        assert_eq!(saved["metrics"], shot["metrics"]);
        let mut args = base.clone();
        let mut expected = original["scene"].clone();
        expected["exposure"] = json!(-1);
        expected["materials"]["shell"]["roughness"] = json!(0.6);
        for (group, entries) in variant.as_object().unwrap() {
            for (name, fields) in entries.as_object().unwrap() {
                for (field, value) in fields.as_object().unwrap() {
                    args["changes"][group][name][field] = value.clone();
                    expected[group][name][field] = value.clone();
                }
            }
        }
        assert_eq!(saved["scene"], expected, "{variant}");
        let single = call("render", args);
        assert_eq!(shot["metrics"], single["metrics"], "{variant}");
        assert_eq!(
            fs::read(shot["png"].as_str().unwrap()).unwrap(),
            fs::read(single["png"].as_str().unwrap()).unwrap(),
            "{variant}"
        );
    }
    assert_eq!(call("inspect", json!({})), original);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn render_variants_accept_both_size_limits_and_combined_changes() {
    let home = workspace();
    for count in [2, 8] {
        let mut variants = vec![json!({}); count];
        variants[0] =
            json!({"materials":{"shell":{"color":"#127c83"}},"lights":{"key":{"power":400}}});
        let args = json!({"variants":variants,"inline":false,"width":64,"height":64,"samples":1});
        let replies = mcp_results(&home, &[], vec![mcp_call("render", args)]);
        let result = mcp_payload(&replies[0]);
        assert_eq!(result["shots"].as_array().unwrap().len(), count);
        assert_eq!(result["nativeTraces"], count);
        assert_eq!(result["bvhBuilds"], 1);
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn invalid_render_variants_publish_nothing() {
    let home = workspace();
    let inspect = || mcp_payload(&mcp_results(&home, &[], vec![mcp_call("inspect", json!({}))])[0]);
    let original = inspect();
    let reject = |mut args: Value| {
        if args.get("width").is_none() {
            args["width"] = json!(64);
            args["height"] = json!(64);
        }
        args["samples"] = json!(1);
        args["inline"] = json!(false);
        let replies = mcp_results(&home, &[], vec![mcp_call("render", args.clone())]);
        assert_eq!(replies[0]["isError"], true, "{args}");
        assert!(!home.join("renders").exists(), "{args}");
    };
    reject(json!({"variants":[{},{}],"width":2048,"height":1025}));
    for variants in [json!({}), json!([]), json!([{}]), json!(vec![json!({}); 9])] {
        reject(json!({"variants":variants}));
    }
    for late in [
        json!(false),
        json!({"exposure":1}),
        json!({"parts":{"stem":{"material":"base"}}}),
        json!({"materials":{"shell":{"roughness":-1}}}),
        json!({"materials":{"new":original["scene"]["materials"]["shell"]}}),
        json!({"lights":{"new":original["scene"]["lights"]["key"]}}),
    ] {
        reject(json!({"variants":[{},{"materials":{"shell":{"color":"#127c83"}}},late]}));
    }
    for mut args in [
        json!({"bundle":true}),
        json!({"meters":[{},{}]}),
        json!({"autoExposure":true}),
    ] {
        args["variants"] = json!([{}, {}]);
        reject(args);
    }
    assert_eq!(inspect(), original);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn grounded_delivery_keeps_floor_in_still_and_replays_selected_glb() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let original = call("inspect", json!({}));
    let args = json!({"bundle":true,"width":96,"height":80,"samples":4,
        "changes":{"parts":{"floor":{"shape":"box","material":"base","position":[0,0,-8],"dimensions":[50,50,1]}}},
        "ground":{"floor":"floor","requireContacts":["foot"]},
        "product":{"heightMm":90,"turntableSeconds":4},"autoExposure":{"objects":["shade"]}});
    let result = call("render", args);
    let path = Path::new(result["manifest"].as_str().unwrap());
    let dir = path.parent().unwrap();
    let read = |path: &Path| serde_json::from_slice::<Value>(&fs::read(path).unwrap()).unwrap();
    let manifest = read(path);
    assert_eq!(manifest["ground"]["verifiedContacts"], json!(["foot"]));
    assert_eq!(manifest["instances"], 5);
    assert_eq!(manifest["request"]["product"]["exclude"], json!(["floor"]));
    assert!(manifest["request"].get("ground").is_none());
    let scene = read(&dir.join("scene.json"));
    assert_eq!(scene["parts"]["foot"]["position"][2], -7.);
    assert_eq!(scene["parts"]["floor"]["position"][2], -8);
    assert_eq!(call("inspect", json!({})), original);
    call("replace", json!({"base":1,"scene":scene,"label":"Reopen"}));
    let replay = call("render", manifest["request"].clone());
    let reopened = read(Path::new(replay["manifest"].as_str().unwrap()));
    assert_eq!(reopened["sha256"], manifest["sha256"]);
    let export = call(
        "export_glb",
        json!({"product":manifest["request"]["product"]}),
    );
    assert_eq!(export["product"], manifest["product"]);
    assert_eq!(
        fs::read(export["asset"].as_str().unwrap()).unwrap(),
        fs::read(dir.join("model.glb")).unwrap()
    );
    fs::remove_dir_all(home).unwrap();
}

fn prefab_ground_scene(home: &Path) -> Value {
    let mut scene: Value = serde_json::from_str(SCENE).unwrap();
    scene["parts"] = json!({
        "floor":{"shape":"box","material":"base","position":[0,0,0],"dimensions":[20,12,2]},
        "post":{"shape":"box","material":"shell","position":[0.,0.,7.],"dimensions":[1,1,4]},
        "pad":{"parent":"post","shape":"box","material":"base","position":[0,0,-3],"dimensions":[2,4,2]}
    });
    scene["prefabs"] = json!({"stand":{"parts":{
        "bar":{"shape":"box","material":"shell","position":[0,0,0],"dimensions":[4,1,1]},
        "foot":{"parent":"bar","shape":"box","material":"base","position":[3,0,0],"dimensions":[2,4,6]}
    }}});
    // The quarter turn puts the left foot's local +X face down. All three feet
    // start at Z=3, with X spans [-8,-2], [-1,1], [7,9] and Y span [-2,2].
    scene["instances"] = json!({
        "left_arm":{"prefab":"stand","position":[-5.,0.,7.],"rotation":[0,90,0],"materials":{"foot":"opal"}},
        "right":{"prefab":"stand","position":[5.,0.,6.]}
    });
    preview_call(
        home,
        "replace",
        json!({"base":1,"label":"Three supports","scene":scene}),
    );
    scene
}

fn prefab_ground_bundle(home: &Path, ground: Value) -> (Value, Value) {
    let receipt = preview_call(
        home,
        "render",
        json!({"bundle":true,"width":64,"height":64,"samples":1,"ground":ground}),
    );
    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let read = |file: &Path| serde_json::from_slice::<Value>(&fs::read(file).unwrap()).unwrap();
    let manifest = read(path);
    let scene = read(&path.with_file_name("scene.json"));
    assert!(manifest["request"].get("ground").is_none());
    let gallery = preview_call(home, "renders", json!({"includeScene":true}));
    let shot = gallery
        .as_array()
        .unwrap()
        .iter()
        .find(|shot| shot["id"] == receipt["renderId"])
        .unwrap();
    assert_eq!(shot["scene"], scene);
    assert_eq!(shot["ground"], manifest["ground"]);
    (manifest, scene)
}

#[test]
fn prefab_ground_all_on_floor_preserves_authored_scene_and_reloads() {
    let home = workspace();
    let source = prefab_ground_scene(&home);
    let ground = json!({"floor":"floor","requireContacts":["right_foot","pad","left_arm_foot"]});
    let (manifest, scene) = prefab_ground_bundle(&home, ground.clone());
    let report = &manifest["ground"];
    assert_eq!(report["objects"], 6);
    assert_eq!(report["planeZ"], 1.);
    assert_eq!(report["before"]["state"], "floating");
    assert_eq!(report["deltaZ"], -2.);
    assert_eq!(report["verified"]["state"], "contact");
    assert_eq!(report["verified"]["lowestCount"], 3);
    assert_eq!(report["verifiedContacts"], ground["requireContacts"]);
    assert!(report.get("footprint").is_none());
    assert_eq!(manifest["instances"], 6);
    assert_eq!(manifest["request"]["product"]["exclude"], json!(["floor"]));
    let mut expected = source.clone();
    expected["parts"]["post"]["position"][2] = json!(5.);
    expected["instances"]["left_arm"]["position"][2] = json!(5.);
    expected["instances"]["right"]["position"][2] = json!(4.);
    assert_eq!(scene, expected);
    assert_eq!(preview_call(&home, "inspect", json!({}))["scene"], source);
    preview_call(
        &home,
        "replace",
        json!({"base":2,"label":"Reopen grounded scene","scene":scene}),
    );
    let (reloaded, unchanged) = prefab_ground_bundle(&home, ground.clone());
    assert_eq!(unchanged, scene);
    assert_eq!(reloaded["ground"]["deltaZ"], 0.);
    assert_eq!(
        reloaded["ground"]["verifiedContacts"],
        ground["requireContacts"]
    );
    assert_eq!(reloaded["sha256"], manifest["sha256"]);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn prefab_ground_exclusive_and_mixed_selections_measure_only_selected_contacts() {
    let home = workspace();
    let source = prefab_ground_scene(&home);
    for (selection, objects, area, margin) in [
        (
            json!({"parts":["post"],"requireContacts":["pad"]}),
            2,
            8.,
            -4.,
        ),
        (
            json!({"instances":["left_arm"],"requireContacts":["left_arm_foot"]}),
            2,
            24.,
            2.,
        ),
        (
            json!({"parts":["post"],"instances":["left_arm"],"requireContacts":["pad"]}),
            4,
            36.,
            2.,
        ),
    ] {
        let mut ground = selection;
        ground["planeZ"] = json!(4);
        ground["loadXY"] = json!([-5, 0]);
        let (manifest, scene) = prefab_ground_bundle(&home, ground.clone());
        let mut expected = source.clone();
        if ground.get("parts").is_some() {
            expected["parts"]["post"]["position"][2] = json!(8.);
        }
        if ground.get("instances").is_some() {
            expected["instances"]["left_arm"]["position"][2] = json!(8.);
        }
        assert_eq!(scene, expected, "{ground}");
        let report = &manifest["ground"];
        assert_eq!(report["objects"], objects);
        assert_eq!(report["before"]["state"], "embedded");
        assert_eq!(report["deltaZ"], 1.);
        assert_eq!(report["verifiedContacts"], ground["requireContacts"]);
        let footprint = &report["footprint"];
        assert_eq!(footprint["vertices"], 4);
        assert_eq!(footprint["loadXY"][0], -5.);
        assert_eq!(footprint["loadXY"][1], 0.);
        assert!((footprint["areaMm2"].as_f64().unwrap() - area).abs() < 1e-8);
        assert!((footprint["marginMm"].as_f64().unwrap() - margin).abs() < 1e-8);
        let edge = footprint["limitingEdgeXY"].as_array().unwrap();
        assert_eq!(edge.len(), 2);
        if margin < 0. {
            assert_eq!(edge[0][0], -1.);
            assert_eq!(edge[1][0], -1.);
        }
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn prefab_ground_invalid_requests_publish_nothing() {
    let home = workspace();
    let source = prefab_ground_scene(&home);
    let invalid = [
        json!({"floor":"floor","parts":["floor"]}),
        json!({"floor":"left_arm_bar"}),
        json!({"floor":"floor","planeZ":0}),
        json!({"instances":["right"]}),
        json!({"planeZ":0,"parts":["pad"]}),
        json!({"planeZ":0,"parts":["left_arm_bar"]}),
        json!({"planeZ":0,"parts":["left_arm"]}),
        json!({"planeZ":0,"parts":[]}),
        json!({"planeZ":0,"instances":[]}),
        json!({"planeZ":0,"instances":null}),
        json!({"planeZ":0,"instances":["stand"]}),
        json!({"planeZ":0,"instances":["right_foot"]}),
        json!({"planeZ":0,"instances":["right"],"requireContacts":["left_arm_foot"]}),
        json!({"planeZ":0,"parts":["post"],"requireContacts":["right_foot"]}),
        json!({"floor":"floor","requireContacts":["left_arm"]}),
        json!({"floor":"floor","requireContacts":["foot"]}),
        json!({"floor":"floor","requireContacts":["left_arm_foot","left_arm_bar"]}),
        json!({"floor":"floor","loadXY":null}),
        json!({"floor":"floor","loadXY":[1]}),
        json!({"floor":"floor","loadXY":[1,2,3]}),
        json!({"floor":"floor","loadXY":[1,"2"]}),
    ];
    let render =
        |ground: &Value| json!({"bundle":true,"width":64,"height":64,"samples":1,"ground":ground});
    let mut requests: Vec<_> = invalid.iter().map(render).collect();
    // The rotated bar fits on this floor but its descendant overhangs the edge.
    let mut narrow = render(&json!({"floor":"floor","instances":["left_arm"]}));
    narrow["changes"] = json!({"parts":{"floor":{"dimensions":[12,12,2]}}});
    requests.push(narrow);
    let calls = requests
        .iter()
        .map(|args| mcp_call("render", args.clone()))
        .collect();
    for (args, reply) in requests.iter().zip(mcp_results(&home, &[], calls)) {
        assert_eq!(reply["isError"], true, "{args}: {reply}");
    }
    assert!(!home.join("renders").exists());
    assert_eq!(preview_call(&home, "inspect", json!({}))["scene"], source);
    fs::remove_dir_all(home).unwrap();
}

fn check_product_review(receipt: &Value, asset: &Path) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine};

    let review = Path::new(receipt["review"].as_str().unwrap());
    assert!(review.is_absolute());
    assert_eq!(review, asset.with_file_name("review.html"));
    let html = fs::read_to_string(review).unwrap();
    let model = STANDARD.encode(fs::read(asset).unwrap());
    assert!(html.contains(&format!(
        r#"<script type="application/octet-stream" id="model">{model}</script>"#
    )));
    html
}

#[test]
fn export_glb_product_review_embeds_the_exported_asset() {
    let home = workspace();
    let export = preview_call(&home, "export_glb", json!({"product":{"review":true}}));
    check_product_review(&export, Path::new(export["asset"].as_str().unwrap()));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn bundle_product_review_embeds_the_model_and_matches_manifest() {
    use sha2::{Digest, Sha256};

    let home = workspace();
    let bundle = preview_call(
        &home,
        "render",
        json!({"bundle":true,"width":64,"height":64,"samples":1,"product":{"review":true}}),
    );
    let path = Path::new(bundle["manifest"].as_str().unwrap());
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let html = check_product_review(&bundle, &path.with_file_name("model.glb"));
    assert_eq!(manifest["review"], "review.html");
    assert_eq!(
        manifest["sha256"]["review.html"],
        format!("{:x}", Sha256::digest(html.as_bytes()))
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn product_review_is_opt_in() {
    let home = workspace();
    for product in [json!({}), json!({"review":false})] {
        let export = preview_call(&home, "export_glb", json!({"product":product}));
        let asset = Path::new(export["asset"].as_str().unwrap());
        assert!(export.get("review").is_none());
        assert!(!asset.with_file_name("review.html").exists());

        let bundle = preview_call(
            &home,
            "render",
            json!({"bundle":true,"width":64,"height":64,"samples":1,"product":product}),
        );
        let path = Path::new(bundle["manifest"].as_str().unwrap());
        let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert!(bundle.get("review").is_none());
        assert!(!path.with_file_name("review.html").exists());
        assert!(manifest.get("review").is_none());
        assert!(manifest["sha256"].get("review.html").is_none());
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn product_review_rejects_non_booleans() {
    let home = workspace();
    for review in [json!("true"), json!(1), json!(null), json!([]), json!({})] {
        let product = json!({"review":review});
        let requests = vec![
            mcp_call("export_glb", json!({"product":product})),
            mcp_call(
                "render",
                json!({"bundle":true,"width":64,"height":64,"samples":1,"product":product}),
            ),
        ];
        for (name, result) in
            ["export_glb", "render"]
                .into_iter()
                .zip(mcp_results(&home, &[], requests))
        {
            assert_eq!(result["isError"], true, "{name} accepted {product}");
        }
    }
    assert!(!home.join("renders").exists());
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn invalid_products_never_publish_partial_deliveries() {
    let home = workspace();
    for product in [
        json!(null),
        json!({"include":[]}),
        json!({"include":["missing"]}),
        json!({"include":["stem"],"exclude":["shade"]}),
        json!({"heightMm":0}),
        json!({"turntableSeconds":0.05}),
        json!({"unknown":true}),
        json!({"exclude":["foot"]}),
    ] {
        let args = json!({"product":product,"bundle":true,"ground":{"planeZ":0,"requireContacts":["foot"]},"width":64,"height":64});
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"render","arguments":args}});
        let reply: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
        assert_eq!(reply["result"]["isError"], true, "{product}");
    }
    assert!(!home.join("renders").exists());
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn local_finish_uses_original_and_never_overwrites_shared_materials() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let original = call("inspect", json!({}));
    let found = call(
        "inspect",
        json!({"find":"stem","select":["/parts/stem","/materials/lagoon"]}),
    );
    assert_eq!(found["parts"]["stem"]["material"], "shell");
    assert_eq!(found["materials"]["shell"]["partCount"], 2);
    assert_eq!(
        found["fields"]["/parts/stem"]["value"],
        original["scene"]["parts"]["stem"]
    );
    assert_eq!(found["fields"]["/materials/lagoon"]["missing"], true);
    for changes in [
        json!({"parts":{"stem":{"material":{"copyAs":"shell"}}}}),
        json!({"parts":{"stem":{"material":{"color":"#ff0000"}}}}),
        json!({"parts":{"stem":{"material":{"copyAs":"a","roughness":-1}}}}),
        json!({"parts":{"stem":{"material":{"copyAs":"a"}},"shade":{"material":{"copyAs":"a"}}}}),
        json!({"parts":{"stem":{"material":{"copyAs":"a"}}},"materials":{"a":{"color":"#ffffff"}}}),
        json!({"parts":{"ghost":{"material":{"copyAs":"a"}}}}),
    ] {
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"edit","arguments":{"base":1,"label":"bad","changes":changes}}});
        let reply: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
        assert_eq!(reply["result"]["isError"], true, "{changes}");
    }
    let changes = json!({"materials":{"shell":{"roughness":0.85}},"parts":{"stem":{"material":{"copyAs":"lagoon","color":"#127c83"}}}});
    let preview = call("export_glb", json!({"changes":changes}));
    assert_eq!(call("inspect", json!({})), original);
    let edited = call("edit", json!({"base":1,"label":"Copy","changes":changes}));
    let mut expected = original["scene"].clone();
    expected["materials"]["lagoon"] = expected["materials"]["shell"].clone();
    expected["materials"]["shell"]["roughness"] = json!(0.85);
    expected["materials"]["lagoon"]["color"] = json!("#127c83");
    expected["parts"]["stem"]["material"] = json!("lagoon");
    assert_eq!(edited["scene"], expected);
    let asset = call("export_glb", json!({}));
    assert_eq!(
        fs::read(preview["asset"].as_str().unwrap()).unwrap(),
        fs::read(asset["asset"].as_str().unwrap()).unwrap()
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn procedural_shape_edits_keep_contours_and_validate_before_commit() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let source: Value = serde_json::from_str(include_str!("../../examples/openwork.json")).unwrap();
    let original = call(
        "replace",
        json!({"scene":source,"base":1,"label":"Original"}),
    );
    let before = call("export_glb", json!({}));
    let changes = json!({"shapes":{"tracery":{"bevel":0.15}}});
    let preview = call("export_glb", json!({"changes":changes}));
    assert_eq!(call("inspect", json!({}))["scene"], original["scene"]);
    for invalid in [
        json!({"bevel":1}),
        json!({"kind":"extrude","depth":1}),
        json!({"holes":null}),
        json!({"creaseAngle":-5}),
        json!({"polygon":[[0,0],[1,1],[0,1],[1,0]]}),
    ] {
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"edit","arguments":{"base":2,"label":"Invalid","changes":{"shapes":{"tracery":invalid}}}}});
        let reply: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
        assert_eq!(reply["result"]["isError"], true, "{invalid}");
    }
    let edit = call(
        "edit",
        json!({"base":2,"label":"Narrower bevel","changes":changes}),
    );
    let mut expected = original["scene"].clone();
    expected["shapes"]["tracery"]["bevel"] = json!(0.15);
    assert_eq!(edit["scene"], expected);
    let after = call("export_glb", json!({}));
    let bytes = |v: &Value| fs::read(v["asset"].as_str().unwrap()).unwrap();
    assert_ne!(bytes(&before), bytes(&after));
    assert_eq!(bytes(&after), bytes(&preview));
    assert_eq!(
        call("restore", json!({"base":3,"revision":2,"label":"Undo"}))["scene"],
        original["scene"]
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn cad_exports_are_repeatable_and_failed_shells_leave_no_files() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let mut scene: Value = serde_json::from_str(include_str!("../../examples/mesh.json")).unwrap();
    call("replace", json!({"base":1,"label":"wedges","scene":scene}));
    let args = json!({"format":"step","material":"clay","revision":2});
    let first = call("export_cad", args.clone());
    assert_eq!(first["objects"], 1);
    assert_eq!(first["solids"], 1);
    let read = |v: &Value| fs::read_to_string(v["path"].as_str().unwrap()).unwrap();
    let step = read(&first);
    assert_eq!(step.matches("ADVANCED_FACE(").count(), 8);
    assert_eq!(step.matches("EDGE_CURVE(").count(), 12);
    let stl = call("export_cad", json!({"format":"stl"}));
    assert_eq!(stl["triangles"], 16);
    let data = fs::read(stl["path"].as_str().unwrap()).unwrap();
    assert_eq!(data.len(), 84 + 16 * 50);
    assert_eq!(data[80..84], 16u32.to_le_bytes());
    scene["assets"]["wedge"]["indices"]
        .as_array_mut()
        .unwrap()
        .truncate(21);
    call(
        "replace",
        json!({"base":2,"label":"missing face","scene":scene}),
    );
    for invalid in [
        json!({"format":"step"}),
        json!({"format":"stl"}),
        json!({"format":"step","material":"missing"}),
        json!({"format":"../step"}),
    ] {
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"export_cad","arguments":invalid}});
        let reply: Value =
            serde_json::from_str(&run(&home, &["mcp", "export_cad"], &format!("{request}\n")))
                .unwrap();
        assert_eq!(reply["result"]["isError"], true, "{reply}");
        if invalid.as_object().unwrap().len() == 1 && invalid["format"] != "../step" {
            assert!(reply.to_string().contains("Open shell"), "{reply}");
        }
    }
    assert_eq!(fs::read_dir(home.join("exports")).unwrap().count(), 2);
    assert_eq!(step, read(&call("export_cad", args)));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn concurrent_edit_wins_while_delivery_is_staged() {
    use std::time::{Duration, Instant};
    let home = workspace();
    run(&home, &["inspect"], "");
    let db = rusqlite::Connection::open(home.join("studio.sqlite")).unwrap();
    // Hold an uncommitted winning edit. The renderer can read the original
    // head and finish its files but cannot commit until we release the lock.
    db.execute_batch("BEGIN IMMEDIATE; INSERT INTO revisions(label,scene) SELECT 'Winner',scene FROM revisions WHERE revision=1").unwrap();
    let child=Command::new(env!("CARGO_BIN_EXE_agentic3d"))
        .env("AGENTIC3D_HOME",&home)
        .args(["edit",r#"{"base":1,"label":"Loser","changes":{"name":"Rejected"},"deliver":{"width":64,"height":64,"samples":1}}"#])
        .stderr(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let renders = home.join("renders");
    let start = Instant::now();
    while !fs::read_dir(&renders)
        .into_iter()
        .flatten()
        .flatten()
        .any(|e| e.path().join("shot.json").exists())
    {
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "no staged render"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    db.execute_batch("COMMIT").unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8(output.stderr)
        .unwrap()
        .contains("Revision conflict"));
    assert_eq!(fs::read_dir(&renders).unwrap().count(), 0);
    assert_eq!(run(&home, &["renders"], "").trim(), "[]");
    let history: Value = serde_json::from_str(&run(&home, &["history"], "")).unwrap();
    assert_eq!(history[0]["label"], "Winner");
    assert_eq!(history.as_array().unwrap().len(), 2);
    drop(db);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn promote_preview_detects_metadata_changes() {
    let home = workspace();
    let picked = selected_preview(&home);
    let path = Path::new(picked["png"].as_str().unwrap()).with_file_name("shot.json");
    let mut shot: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    shot["scene"]["exposure"] = json!(3);
    fs::write(path, shot.to_string()).unwrap();
    reject_preview(&home, 1, json!({"renderId":picked["id"]}));
    fs::remove_dir_all(home).unwrap();
}

fn check_sampled_promotion(source: &Value, pose: Value, variant_material: Option<&str>) {
    let home = workspace();
    let call = |name, args| preview_call(&home, name, args);
    call(
        "replace",
        json!({"base":1,"label":"Original","scene":source,"select":[]}),
    );
    let mut expected = source.clone();
    expected["exposure"] = json!(-1);
    let mut args = pose.clone();
    args["width"] = json!(80);
    args["height"] = json!(64);
    args["samples"] = json!(1);
    args["inline"] = json!(false);
    args["changes"] = json!({"exposure":-1});
    if let Some(material) = variant_material {
        expected["materials"][material]["color"] = json!("#127c83");
        args["variants"] = json!([{},{"materials":{(material):{"color":"#127c83"}}}]);
    }
    let preview = call("render", args);
    let shot = if variant_material.is_some() {
        assert_eq!(preview["shots"].as_array().unwrap().len(), 2);
        &preview["shots"][1]
    } else {
        &preview
    };
    let png = fs::read(shot["png"].as_str().unwrap()).unwrap();
    assert_eq!(call("inspect", json!({}))["scene"], *source);

    let receipt = call(
        "replace",
        json!({"base":2,"label":"Picked pose","scene":{"renderId":shot["renderId"]},"deliver":{}}),
    );
    assert_eq!(receipt["revision"], 3);
    assert_eq!(call("inspect", json!({}))["scene"], expected);
    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let dir = path.parent().unwrap();
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(manifest["reusedRenderId"], shot["renderId"]);
    assert_eq!(fs::read(dir.join("render.png")).unwrap(), png);
    let editable: Value =
        serde_json::from_slice(&fs::read(dir.join("scene.json")).unwrap()).unwrap();
    assert_eq!(editable, expected);

    let reopened = workspace();
    preview_call(
        &reopened,
        "replace",
        json!({"base":1,"label":"Reopened","scene":editable,"select":[]}),
    );
    if let Some(replay) = pose.get("replay") {
        let game = preview_call(
            &reopened,
            "replay_game",
            json!({"revision":2,"inputs":replay["inputs"]}),
        );
        assert_eq!(game["status"], "won");
    }
    let mut export = pose.clone();
    export.as_object_mut().unwrap().remove("freeze");
    let model = preview_call(&reopened, "export_glb", export);
    let glb = fs::read(model["asset"].as_str().unwrap()).unwrap();
    assert_eq!(fs::read(dir.join("model.glb")).unwrap(), glb);

    let mut request = manifest["request"].clone();
    for (key, value) in pose.as_object().unwrap() {
        assert_eq!(&request[key], value);
    }
    request["bundle"] = json!(true);
    let rerender = preview_call(&reopened, "render", request);
    let bundle = Path::new(rerender["manifest"].as_str().unwrap())
        .parent()
        .unwrap();
    assert_eq!(fs::read(bundle.join("render.png")).unwrap(), png);
    assert_eq!(fs::read(bundle.join("model.glb")).unwrap(), glb);
    fs::remove_dir_all(reopened).unwrap();
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn promote_preview_preserves_animation_tracks_and_sampled_pose() {
    let scene: Value = serde_json::from_str(include_str!("../../examples/animation.json")).unwrap();
    for freeze in [false, true] {
        let pose = json!({"time":0.25,"freeze":freeze});
        check_sampled_promotion(&scene, pose.clone(), None);
        check_sampled_promotion(&scene, pose, Some("copper"));
    }
}

#[test]
fn promote_preview_preserves_playable_game_and_winning_pose() {
    let game: Value =
        serde_json::from_str(include_str!("../../examples/lantern-run.json")).unwrap();
    let replay: Value =
        serde_json::from_str(include_str!("../../examples/replays/lantern-run.json")).unwrap();
    let pose = json!({"replay":replay});
    check_sampled_promotion(&game, pose.clone(), None);
    check_sampled_promotion(&game, pose, Some("blue"));
}

#[test]
fn promote_preview_can_rerender_a_metered_pick_at_final_resolution() {
    let home = workspace();
    let batch = preview_call(
        &home,
        "render",
        json!({"width":64,"height":64,"samples":1,"meters":[{},{"targetLuma":100}]}),
    );
    let shot = &batch["shots"][1];
    let receipt = preview_call(
        &home,
        "replace",
        json!({"base":1,"label":"Darker","scene":{"renderId":shot["renderId"]},"deliver":{"width":128,"height":80,"samples":2}}),
    );
    assert!(receipt.get("reusedRenderId").is_none());
    let gallery = preview_call(&home, "renders", json!({"includeScene":true}));
    assert_eq!(gallery[0]["width"], 128);
    assert_eq!(gallery[0]["height"], 80);
    assert_eq!(gallery[0]["scene"]["exposure"], shot["changes"]["exposure"]);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn promote_preview_rerender_inherits_time_and_meter_but_keeps_keyframes() {
    let home = workspace();
    let mut scene: Value =
        serde_json::from_str(include_str!("../../examples/animation.json")).unwrap();
    scene["animation"]["tracks"]
        .as_array_mut()
        .unwrap()
        .push(json!({"target":"exposure","keys":[{"time":0,"value":0.5},{"time":4,"value":1.5}]}));
    preview_call(
        &home,
        "replace",
        json!({"base":1,"label":"Animated","scene":scene}),
    );
    let conflict = json!({"width":64,"height":64,"samples":1,"time":1.25,"freeze":true,"variants":[{},{"lights":{"key":{"power":400}}}]});
    let result = mcp_results(&home, &[], vec![mcp_call("render", conflict)]);
    assert_eq!(result[0]["isError"], true);
    assert!(result[0]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("lights.key.power"));
    assert_eq!(preview_call(&home, "renders", json!({})), json!([]));

    let review = preview_call(
        &home,
        "render",
        json!({"time":1.25,"freeze":true,"width":64,"height":80,"samples":2,"sampler":"paired","denoise":"smooth","sampleSeed":39,"toneMapping":"filmic","meters":[{},{"targetLuma":110}]}),
    );
    let shot = &review["shots"][1];
    let ev = &shot["changes"]["exposure"];
    let receipt = preview_call(
        &home,
        "replace",
        json!({"base":2,"label":"Metered pose","scene":{"renderId":shot["renderId"]},"deliver":{"scale":2,"samples":3}}),
    );
    assert_eq!(preview_call(&home, "inspect", json!({}))["scene"], scene);
    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(manifest["request"]["exposure"], *ev);
    assert_eq!(manifest["request"]["time"], 1.25);
    assert_eq!(manifest["request"]["freeze"], true);
    let reference = preview_call(
        &home,
        "render",
        json!({"time":1.25,"freeze":true,"width":128,"height":160,"samples":3,"exposure":ev,"sampler":"paired","denoise":"smooth","sampleSeed":39,"toneMapping":"filmic"}),
    );
    assert_eq!(
        fs::read(path.with_file_name("render.png")).unwrap(),
        fs::read(reference["png"].as_str().unwrap()).unwrap()
    );
    assert!(manifest["request"].get("scale").is_none());
    let again = preview_call(&home, "render", json!({"settingsFrom":3}));
    let second = Path::new(again["manifest"].as_str().unwrap());
    assert_eq!(
        fs::read(path.with_file_name("render.png")).unwrap(),
        fs::read(second.with_file_name("render.png")).unwrap()
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn native_lighting_studio_preserves_existing_key() {
    check_lighting_search("studio", 7);
}

#[test]
fn native_lighting_camera_fill_with_object_and_region_metering() {
    check_lighting_search("camera-fill", 2);
}

#[test]
fn native_fill_sweep_replays_every_power() {
    check_lighting_search("fill-sweep", 6);
}

fn check_lighting_search(strategy: &str, count: usize) {
    let home = workspace();
    let call = |name, args| preview_call(&home, name, args);
    let base = json!({"width":96,"height":64,"samples":4,"inline":false});
    let mut args = base.clone();
    args["lighting"] = json!(strategy);
    if strategy == "studio" {
        let mut scene = call("inspect", json!({}))["scene"].clone();
        scene["lights"]["studioKey"] = scene["lights"]["key"].clone();
        scene["lights"]["studioKey"]["power"] = json!(0);
        call(
            "replace",
            json!({"base":1,"label":"Existing studio key","scene":scene}),
        );
    } else {
        args["autoExposure"] = json!({"objects":["shade"],"targetLuma":165,
            "region":{"x":0.1,"y":0,"width":0.8,"height":0.5}});
    }
    let original = call("inspect", json!({}));
    let revision = original["revision"].as_u64().unwrap();
    args["revision"] = json!(revision);
    let replies = mcp_results(&home, &[], vec![mcp_call("render", args.clone())]);
    let result = mcp_payload(&replies[0]);
    assert_eq!(replies[0]["content"].as_array().unwrap().len(), 1);
    assert_eq!(result["revision"], revision);
    assert_eq!(result["nativeTraces"], count);
    assert_eq!(result["bvhBuilds"], 1);
    let shots = result["shots"].as_array().unwrap();
    assert_eq!(shots.len(), count);
    let sheet = fs::read(result["png"].as_str().unwrap()).unwrap();
    let mut reader = png::Decoder::new(sheet.as_slice()).read_info().unwrap();
    let mut pixels = vec![0; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut pixels).unwrap();
    assert!(frame.width * frame.height >= 96 * 64 * count as u32);

    let gallery = call("renders", json!({"includeScene":true}));
    let entries = gallery.as_array().unwrap();
    assert_eq!(entries.len(), count);
    let mut best = 0;
    let mut best_score = f64::NEG_INFINITY;
    let mut rigs = Vec::new();
    for (i, shot) in shots.iter().enumerate() {
        let score = shot["score"].as_f64().unwrap();
        // A strict improvement keeps the first candidate on a tie.
        if score > best_score {
            best = i;
            best_score = score;
        }
        assert!(!shot["label"].as_str().unwrap().trim().is_empty());
        assert!(shot["exposure"].is_number());
        let id = shot["renderId"].as_str().unwrap();
        assert!(!id.is_empty());
        let saved = entries.iter().find(|entry| entry["id"] == id).unwrap();
        assert_eq!(saved["revision"], revision);
        assert_eq!(saved["png"], shot["png"]);
        assert_eq!(saved["label"], shot["label"]);
        assert_eq!(saved["metering"]["score"], shot["score"]);
        let scene = &saved["scene"];
        assert_eq!(scene["exposure"], shot["exposure"]);
        let lights = &scene["lights"];
        let authored = &original["scene"]["lights"];
        if i == 0 {
            assert_eq!(shot["label"], "original");
            assert_eq!(lights, authored);
        } else {
            for (name, light) in authored.as_object().unwrap() {
                assert_eq!(&lights[name], light, "shot {i} changed {name}");
            }
            let added = if strategy == "studio" {
                assert!(lights["studioKey1"]["power"].as_f64().unwrap() > 0.);
                3
            } else {
                1
            };
            assert_eq!(
                lights.as_object().unwrap().len(),
                authored.as_object().unwrap().len() + added
            );
        }
        assert!(!rigs.contains(&lights), "duplicate rig at shot {i}");
        rigs.push(lights);

        let replay = workspace();
        preview_call(
            &replay,
            "replace",
            json!({"base":1,"label":"Independent rig","scene":scene}),
        );
        let single = preview_call(&replay, "render", base.clone());
        let png = fs::read(shot["png"].as_str().unwrap()).unwrap();
        assert_eq!(
            png,
            fs::read(single["png"].as_str().unwrap()).unwrap(),
            "{id}"
        );
        if let Some(meter) = args.get("autoExposure") {
            let mut metered = base.clone();
            metered["autoExposure"] = meter.clone();
            metered["changes"] = json!({"exposure":original["scene"]["exposure"]});
            // A lighting search scores shadow detail as well as exposure.
            // Re-meter this saved rig as the control of an independent search.
            metered["lighting"] = json!("camera-fill");
            let reference = preview_call(&replay, "render", metered);
            let control = &reference["shots"][0];
            assert_eq!(control["label"], "original");
            assert_eq!(control["exposure"], shot["exposure"]);
            assert_eq!(control["score"], shot["score"]);
        }
        fs::remove_dir_all(replay).unwrap();
    }
    assert_eq!(result["winner"], best);
    assert_eq!(result["renderId"], shots[best]["renderId"]);
    assert_eq!(call("inspect", json!({})), original);

    let picked = entries
        .iter()
        .find(|entry| entry["id"] == result["renderId"])
        .unwrap();
    let png = fs::read(picked["png"].as_str().unwrap()).unwrap();
    let receipt = call(
        "replace",
        json!({"base":revision,"label":"Winning rig",
            "scene":{"renderId":result["renderId"]},"deliver":{}}),
    );
    assert_eq!(receipt["revision"], revision + 1);
    let current = call("inspect", json!({}));
    assert_eq!(current["revision"], revision + 1);
    assert_eq!(current["scene"], picked["scene"]);
    let manifest = Path::new(receipt["manifest"].as_str().unwrap());
    let delivery: Value = serde_json::from_slice(&fs::read(manifest).unwrap()).unwrap();
    assert_eq!(delivery["reusedRenderId"], picked["id"]);
    assert_eq!(
        fs::read(manifest.with_file_name("render.png")).unwrap(),
        png
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn native_lighting_rejects_incompatible_options_without_publishing() {
    let home = workspace();
    let original = preview_call(&home, "inspect", json!({}));
    for extra in [
        json!({"variants":[{},{}]}),
        json!({"meters":[{},{}]}),
        json!({"exposure":0}),
        json!({"autoExposure":false}),
        json!({"bundle":true}),
        json!({"lighting":"unknown"}),
    ] {
        let mut args =
            json!({"lighting":"studio","width":96,"height":64,"samples":4,"inline":false});
        args.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let replies = mcp_results(&home, &[], vec![mcp_call("render", args.clone())]);
        assert_eq!(replies[0]["isError"], true, "{args}");
        assert!(!home.join("renders").exists(), "{args}");
    }
    assert_eq!(preview_call(&home, "inspect", json!({})), original);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn native_lighting_equal_scores_pick_first() {
    let home = workspace();
    let call = |name, args| preview_call(&home, name, args);
    // Both rigs saturate the central white patch. Reward white with no clipping penalty.
    let mut scene = call("inspect", json!({}))["scene"].clone();
    scene["camera"] = json!({"eye":[0,-30,0],"target":[0,0,0],"span":20});
    scene["parts"] = json!({"panel":{"shape":"box","material":"opal",
        "position":[0,0,0],"dimensions":[10,1,10]}});
    scene["materials"]["opal"]["color"] = json!("#ffffff");
    scene["lights"] = json!({"key":{"position":[0,-15,0],"size":4,
        "power":100000,"color":"#ffffff"}});
    call(
        "replace",
        json!({"base":1,"label":"White panel","scene":scene}),
    );
    let result = call(
        "render",
        json!({"lighting":"camera-fill","width":96,"height":64,"samples":4,"inline":false,
            "autoExposure":{"objects":["panel"],"targetLuma":255,"minContrast":0,"maxClipping":1,
                "region":{"x":0.45,"y":0.45,"width":0.1,"height":0.1}}}),
    );
    let shots = result["shots"].as_array().unwrap();
    assert_eq!(shots.len(), 2);
    assert!(shots[0]["score"].is_number());
    assert_eq!(shots[0]["score"], shots[1]["score"]);
    assert_eq!(result["winner"], 0);
    assert_eq!(result["renderId"], shots[0]["renderId"]);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn native_lighting_compact_winner_matches_sheet_and_reopens_at_pose() {
    let home = workspace();
    let call = |name, args| preview_call(&home, name, args);
    let scene: Value = serde_json::from_str(include_str!("../../examples/animation.json")).unwrap();
    call(
        "replace",
        json!({"base":1,"label":"Animated","scene":scene,"select":[]}),
    );
    let mut args = json!({"time":1.25,"freeze":true,"width":96,"height":64,"samples":4,"lighting":"studio","inline":false});
    let result = call("render", args.clone());
    let index = result["winner"].as_u64().unwrap() as usize;
    let best = &result["shots"][index];
    args["winnerOnly"] = json!(true);
    let compact = call("render", args);
    assert!(compact.get("shots").is_none());
    assert_eq!(compact["winner"], index);
    for key in ["score", "exposure", "label"] {
        assert_eq!(compact[key], best[key]);
    }
    let image = fs::read(compact["png"].as_str().unwrap()).unwrap();
    assert_eq!(image, fs::read(best["png"].as_str().unwrap()).unwrap());
    let receipt = call(
        "replace",
        json!({"base":2,"label":"Relit","scene":{"renderId":compact["renderId"]},"deliver":{}}),
    );
    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let rerender = call("render", manifest["request"].clone());
    assert_eq!(image, fs::read(rerender["png"].as_str().unwrap()).unwrap());
    assert_eq!(
        call("inspect", json!({}))["scene"]["animation"],
        scene["animation"]
    );
    fs::remove_dir_all(home).unwrap();
}

fn verified_lighting_request() -> Value {
    json!({"lighting":"studio","width":80,"height":64,"samples":2,"inline":false,
        "verify":{"width":128,"height":96,"samples":8,"alternatives":2}})
}

#[test]
fn verified_lighting_ranks_previews_and_publishes_only_finalists() {
    let args = verified_lighting_request();
    let preview_home = workspace();
    let mut preview_args = args.clone();
    preview_args.as_object_mut().unwrap().remove("verify");
    let preview = preview_call(&preview_home, "render", preview_args);
    let candidates = preview["shots"].as_array().unwrap();
    assert_eq!(candidates.len(), 7);
    assert_eq!(candidates[0]["label"], "original");
    let previews = preview_call(&preview_home, "renders", json!({"includeScene":true}));

    // Rank only added rigs, preserving preview order on ties.
    let mut added: Vec<_> = (1..candidates.len()).collect();
    added.sort_by(|&a, &b| {
        let score = |i: usize| candidates[i]["score"].as_f64().unwrap();
        score(b).partial_cmp(&score(a)).unwrap()
    });
    let mut finalists = [0, added[0], added[1]];
    finalists.sort_unstable();

    let home = workspace();
    let call = |name, args| preview_call(&home, name, args);
    let original = call("inspect", json!({}));
    let result = call("render", args);
    assert_eq!(result["nativeTraces"], 10);
    assert_eq!(result["bvhBuilds"], 2);
    assert_eq!(result["previewCount"], 7);
    assert_eq!(result["previewWinner"], preview["winner"]);
    let shots = result["shots"].as_array().unwrap();
    assert_eq!(shots.len(), finalists.len());
    let gallery = call("renders", json!({"includeScene":true}));
    let entries = gallery.as_array().unwrap();
    assert_eq!(entries.len(), shots.len());

    let mut winner = 0;
    let mut best_score = f64::NEG_INFINITY;
    for (i, &index) in finalists.iter().enumerate() {
        let candidate = &candidates[index];
        let shot = &shots[i];
        assert_eq!(shot["previewIndex"], index);
        assert_eq!(shot["label"], candidate["label"]);
        assert_eq!(shot["exposure"], candidate["exposure"]);
        let score = shot["score"].as_f64().unwrap();
        if score > best_score {
            winner = i;
            best_score = score;
        }
        let saved = entries
            .iter()
            .find(|e| e["id"] == shot["renderId"])
            .unwrap();
        assert_eq!(saved["width"], 128);
        assert_eq!(saved["height"], 96);
        assert_eq!(saved["samples"], 8);
        assert_eq!(saved["png"], shot["png"]);
        assert_eq!(saved["label"], shot["label"]);
        assert_eq!(saved["metering"]["score"], shot["score"]);
        let source = previews
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == candidate["renderId"])
            .unwrap();
        assert_eq!(saved["scene"], source["scene"]);
        assert_eq!(saved["scene"]["exposure"], shot["exposure"]);

        let replay = workspace();
        preview_call(
            &replay,
            "replace",
            json!({"base":1,"label":"Pinned preview","scene":source["scene"]}),
        );
        let single = preview_call(
            &replay,
            "render",
            json!({"width":128,"height":96,"samples":8,"inline":false}),
        );
        assert_eq!(
            fs::read(shot["png"].as_str().unwrap()).unwrap(),
            fs::read(single["png"].as_str().unwrap()).unwrap(),
            "preview {index}"
        );
        fs::remove_dir_all(replay).unwrap();
    }
    assert_eq!(result["winner"], winner);
    assert_eq!(result["renderId"], shots[winner]["renderId"]);
    assert_eq!(call("inspect", json!({})), original);
    call(
        "replace",
        json!({"base":1,"label":"Verified winner","scene":{"renderId":result["renderId"]}}),
    );
    let picked = entries
        .iter()
        .find(|e| e["id"] == result["renderId"])
        .unwrap();
    assert_eq!(call("inspect", json!({}))["scene"], picked["scene"]);
    fs::remove_dir_all(home).unwrap();
    fs::remove_dir_all(preview_home).unwrap();
}

#[test]
fn verified_lighting_winner_only_defaults_to_one_alternative() {
    let home = workspace();
    let mut args = verified_lighting_request();
    args["autoExposure"] = json!({"objects":"auto"});
    args["verify"]["alternatives"] = json!(1);
    let full = preview_call(&home, "render", args.clone());
    assert_eq!(full["shots"].as_array().unwrap().len(), 2);
    let best = &full["shots"][full["winner"].as_u64().unwrap() as usize];
    args["verify"]
        .as_object_mut()
        .unwrap()
        .remove("alternatives");
    args["winnerOnly"] = json!(true);
    let compact = preview_call(&home, "render", args);
    assert!(compact.get("shots").is_none());
    assert_eq!(compact["nativeTraces"], 9);
    assert_eq!(compact["bvhBuilds"], 2);
    assert_eq!(compact["previewCount"], 7);
    assert_eq!(compact["previewWinner"], full["previewWinner"]);
    assert_eq!(compact["winner"], full["winner"]);
    for key in ["previewIndex", "label", "score", "exposure"] {
        assert_eq!(compact[key], best[key]);
    }
    assert_eq!(
        fs::read(compact["png"].as_str().unwrap()).unwrap(),
        fs::read(best["png"].as_str().unwrap()).unwrap()
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn verified_lighting_accepts_all_six_alternatives() {
    let home = workspace();
    let mut args = verified_lighting_request();
    args["verify"]["alternatives"] = json!(6);
    let result = preview_call(&home, "render", args);
    let shots = result["shots"].as_array().unwrap();
    assert_eq!(shots.len(), 7);
    for (index, shot) in shots.iter().enumerate() {
        assert_eq!(shot["previewIndex"], index);
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn verified_lighting_invalid_requests_publish_nothing() {
    let home = workspace();
    let original = preview_call(&home, "inspect", json!({}));
    let reject = |args: Value| {
        let replies = mcp_results(&home, &[], vec![mcp_call("render", args.clone())]);
        assert_eq!(replies[0]["isError"], true, "{args}");
        assert!(!home.join("renders").exists(), "{args}");
    };
    let mut plain = verified_lighting_request();
    plain.as_object_mut().unwrap().remove("lighting");
    reject(plain);
    for key in ["width", "height", "samples"] {
        let mut args = verified_lighting_request();
        args["verify"].as_object_mut().unwrap().remove(key);
        reject(args);
    }
    for (key, value) in [
        ("unknown", json!(true)),
        ("width", json!(63)),
        ("width", json!(4097)),
        ("height", json!(63)),
        ("height", json!(4097)),
        ("samples", json!(0)),
        ("samples", json!(513)),
        ("alternatives", json!(0)),
        ("alternatives", json!(7)),
        ("alternatives", json!(1.5)),
    ] {
        let mut args = verified_lighting_request();
        args["verify"][key] = value;
        reject(args);
    }
    for verify in [
        json!(true),
        // Two added rigs fit the budget. Including the original exceeds it.
        json!({"width":2048,"height":1024,"samples":1,"alternatives":2}),
    ] {
        let mut args = verified_lighting_request();
        args["verify"] = verify;
        reject(args);
    }
    assert_eq!(preview_call(&home, "inspect", json!({})), original);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn verified_lighting_reuses_identical_quality_and_pins_subject() {
    let home = workspace();
    let call = |name, args| preview_call(&home, name, args);
    let mut args = json!({"lighting":"camera-fill","width":64,"height":64,"samples":2,
        "autoExposure":{"objects":"auto"},
        "changes":{"camera":{"eye":[0,-30,0]},"parts":{"backdrop":{"shape":"box","material":"base","position":[0,10,0],"dimensions":[25,1,25]}}},
        "verify":{"width":64,"height":64,"samples":2}});
    let first = call("render", args.clone());
    assert_eq!(first["nativeTraces"], 2);
    assert_eq!(first["bvhBuilds"], 1);
    assert_eq!(first["winner"], first["previewWinner"]);
    args["verify"]["width"] = json!(192);
    let second = call("render", args);
    assert_eq!(second["nativeTraces"], 4);
    assert_eq!(second["bvhBuilds"], 2);
    let gallery = call("renders", json!({}));
    for entry in gallery.as_array().unwrap() {
        assert_eq!(entry["metering"]["excludedBackdrop"], "backdrop");
        if entry["width"] == 192 {
            assert_eq!(entry["metering"]["fixed"], true);
        }
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn sweep_bands_derive_one_placement_and_reassemble_for_cad() {
    let home = workspace();
    let call = |tool, args| preview_call(&home, tool, args);
    let mut scene: Value = serde_json::from_str(SCENE).unwrap();
    scene["shapes"] = json!({"arc":{"kind":"sweep","path":[[1,0,0],[1,0,6],[1,0,12]],"radius":2,"caps":["round","flat"]}});
    scene["parts"] = json!({
        "a":{"shape":"procedural","asset":"arc","sweepSpans":[0,1],"material":"shell"},
        "b":{"shape":"procedural","asset":"arc","sweepSpans":[1,2],"material":"base"}
    });
    let saved = call("replace", json!({"base":1,"scene":scene,"label":"Bands"}));
    for id in ["a", "b"] {
        let part = &saved["scene"]["parts"][id];
        assert_eq!(part["position"], json!([1., 0., 5.]));
        assert_eq!(part["dimensions"], json!([4., 4., 14.]));
    }
    for format in ["step", "stl"] {
        let result = call("export_cad", json!({"format":format}));
        assert_eq!(result["objects"], 1);
        assert_eq!(result["solids"], 1);
        assert_eq!(result["triangles"], 640);
    }
    for range in [json!([0, 0]), json!([0, 3]), json!([1, 0]), json!([-1, 1])] {
        let result = mcp_results(
            &home,
            &[],
            vec![mcp_call(
                "edit",
                json!({"base":2,"label":"bad","changes":{"parts":{"a":{"sweepSpans":range}}}}),
            )],
        );
        assert_eq!(result[0]["isError"], true);
    }
    assert_eq!(call("inspect", json!({"select":[]}))["revision"], 2);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn only_selected_sweep_spans_collide() {
    let home = workspace();
    let mut scene: Value =
        serde_json::from_str(include_str!("../../examples/ring-drop.json")).unwrap();
    scene["generator"] = json!("assembly");
    scene["parameters"] = json!({});
    scene["shapes"] =
        json!({"form":{"kind":"sweep","path":[[-5,0,0],[5,0,0],[15,0,0]],"radius":2}});
    scene["parts"]["form"] =
        json!({"shape":"procedural","asset":"form","sweepSpans":[1,2],"material":"surface"});
    preview_call(
        &home,
        "replace",
        json!({"base":1,"scene":scene,"label":"Partial tube"}),
    );
    // Both balls start over the full tube. Only the right half is solid.
    let result = preview_call(&home, "simulate", json!({"steps":30,"stride":30}));
    let motion = &result["frames"][1]["motion"];
    assert_eq!(motion["through"]["velocityMmS"][2], -50.);
    assert!(motion["rim"]["velocityMmS"][2].as_f64().unwrap() > 0.);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn library_paging_is_sorted_and_search_does_not_invent_a_revision() {
    let home = workspace();
    let library = library_fixture(&home);
    for i in (0..24).rev() {
        fs::write(library.join(format!("Item{i:02}.json")), SCENE).unwrap();
    }
    fs::create_dir(library.join("Dir.json")).unwrap();
    fs::write(library.join("bad name.json"), SCENE).unwrap();
    let results = mcp_results_with_library(
        &home,
        &["mcp", "--compact", "inspect"],
        vec![
            mcp_call("inspect", json!({"library":true})),
            mcp_call("inspect", json!({"library":true,"offset":24})),
            mcp_call(
                "inspect",
                json!({"library":"Item00","find":"shell","select":["/name"]}),
            ),
        ],
        Some(&library),
    );
    let first = mcp_payload(&results[0]);
    assert_eq!(first["projects"][0], "Cove");
    assert_eq!(first["projects"].as_array().unwrap().len(), 24);
    assert_eq!(first["nextOffset"], 24);
    assert_eq!(mcp_payload(&results[1]), json!({"projects":["Item23"]}));
    let found = mcp_payload(&results[2]);
    assert!(found.get("revision").is_none());
    assert_eq!(found["library"], "Item00");
    assert!(found["materials"]["shell"].is_object());
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn required_cli_commands_accept_piped_json_without_a_dash() {
    let home = workspace();
    let source: Value = serde_json::from_str(SCENE).unwrap();
    let request = json!({"base":1,"label":"Pipe","scene":source,"select":[]});
    let saved: Value =
        serde_json::from_str(&run(&home, &["replace"], &request.to_string())).unwrap();
    assert_eq!(saved["revision"], 2);
    let edit = json!({"base":2,"label":"Rename","changes":{"name":"Piped edit"},"select":[]});
    let edited: Value = serde_json::from_str(&run(&home, &["edit"], &edit.to_string())).unwrap();
    assert_eq!(edited["revision"], 3);
    // Valid zero-argument reads must not silently consume inherited data.
    let latest: Value =
        serde_json::from_str(&run(&home, &["inspect"], r#"{"revision":2}"#)).unwrap();
    assert_eq!(latest["scene"]["name"], "Piped edit");
    let old: Value =
        serde_json::from_str(&run(&home, &["inspect", "-"], r#"{"revision":2}"#)).unwrap();
    assert_eq!(old["scene"], source);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn cli_pipe_and_library_hints_respect_tool_scope() {
    let home = workspace();
    let library = library_fixture(&home);
    for flag in ["--compact", "--index"] {
        let args = ["help", flag, "replace"];
        let plain: Value = serde_json::from_str(&run(&home, &args, "")).unwrap();
        assert!(plain["usage"].as_str().unwrap().contains("TOOL -"));
        assert!(plain["python"].as_str().unwrap().contains("init python"));
        assert!(plain.get("library").is_none());
        let enabled: Value =
            serde_json::from_str(&run_with_library(&home, &args, "", Some(&library))).unwrap();
        assert!(enabled["library"].as_str().unwrap().contains("library:ID"));
        let scoped: Value = serde_json::from_str(&run_with_library(
            &home,
            &["help", flag, "inspect"],
            "",
            Some(&library),
        ))
        .unwrap();
        assert!(scoped.get("python").is_none());
        assert!(scoped.get("library").is_none());
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn edge_budget_is_bounded_and_replays_without_changing_the_filter() {
    let home = workspace();
    let call = |name: &str, args: Value| -> Value {
        serde_json::from_str(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let pixels = |shot: &Value| fs::read(shot["png"].as_str().unwrap()).unwrap();
    for backend in [
        "cpu",
        #[cfg(all(feature = "metal", target_os = "macos"))]
        "metal",
    ] {
        for (cap, denoise) in [(17, json!(false)), (32, json!("studio"))] {
            let mut args = json!({"backend":backend,"width":96,"height":80,"samples":cap,
                "sampler":"paired","adaptive":"edges","denoise":denoise});
            let result = call("render", args.clone());
            assert_eq!(result["adaptive"], "edges");
            let stats = &result["sampling"];
            assert_eq!(stats["minimum"], (cap + 1) / 2);
            assert_eq!(stats["maximum"], cap);
            let total = stats["total"].as_i64().unwrap();
            assert!(total < 96 * 80 * cap && total > 96 * 80 * ((cap + 1) / 2));
            assert_eq!((total - 96 * 80 * ((cap + 1) / 2)) % (cap / 2), 0);
            assert_eq!(pixels(&result), pixels(&call("render", args.clone())));
            args["adaptive"] = json!(false);
            args["samples"] = json!((cap + 1) / 2);
            let fixed = call("render", args);
            assert_ne!(pixels(&result), pixels(&fixed));
        }
    }
    let receipt = call(
        "edit",
        json!({"base":1,"label":"Edges","changes":{"name":"Preview"},
        "deliver":{"width":80,"height":64,"samples":32,"adaptive":"edges","denoise":"studio"}}),
    );
    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(manifest["request"]["adaptive"], "edges");
    assert_eq!(
        pixels(&call("render", manifest["request"].clone())),
        fs::read(path.parent().unwrap().join("render.png")).unwrap()
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn edge_budget_keeps_complete_spectral_weights() {
    let home = workspace();
    let mut scene: Value = serde_json::from_str(SCENE).unwrap();
    scene["camera"] = json!({"eye":[0,-40,0],"target":[0,0,0],"span":8});
    scene["materials"]["opal"] = json!({"kind":"glass","color":"#cceeff","ior":2.4,"roughness":0.002,"dispersion":0.044,"attenuationDistance":5});
    scene["parts"] =
        json!({"pane":{"shape":"box","position":[0,0,0],"dimensions":[16,1,16],"material":"opal"}});
    run(
        &home,
        &["replace", "-"],
        &json!({"base":1,"label":"Pane","scene":scene}).to_string(),
    );
    let render = |args: &Value| -> Value {
        serde_json::from_str(&run(&home, &["render", "-"], &args.to_string())).unwrap()
    };
    for backend in [
        "cpu",
        #[cfg(all(feature = "metal", target_os = "macos"))]
        "metal",
    ] {
        for cap in [17, 24] {
            let mut args = json!({"backend":backend,"width":64,"height":64,"samples":cap,"sampler":"paired","adaptive":"edges"});
            let result = render(&args);
            assert_eq!(result["sampling"]["minimum"], cap);
            args["adaptive"] = json!(false);
            let full = render(&args);
            assert_eq!(
                fs::read(result["png"].as_str().unwrap()).unwrap(),
                fs::read(full["png"].as_str().unwrap()).unwrap()
            );
        }
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn split_sampler_keeps_primary_counts_and_reproduces_saved_glass() {
    let home = workspace();
    let call = |name: &str, args: Value| -> Value {
        serde_json::from_str(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let pixels = |result: &Value| fs::read(result["png"].as_str().unwrap()).unwrap();
    let mut args =
        json!({"width":96,"height":80,"samples":6,"sampleSeed":7,"sampler":"progressive"});
    let plain = pixels(&call("render", args.clone()));
    args["sampler"] = json!("split");
    assert_eq!(plain, pixels(&call("render", args.clone())));
    let mut scene: Value = serde_json::from_str(SCENE).unwrap();
    scene["materials"]["opal"] = json!({"kind":"glass","color":"#b3e2ff","roughness":0.01,"ior":2.417,"dispersion":0.044,"attenuationDistance":5});
    let saved = call(
        "replace",
        json!({"base":1,"scene":scene,"label":"Glass","deliver":args}),
    );
    let folder = Path::new(saved["manifest"].as_str().unwrap())
        .parent()
        .unwrap();
    let result = call("render", args.clone());
    assert_eq!(result["sampler"], "split");
    assert_eq!(result["sampling"]["total"], 96 * 80 * 6);
    assert_eq!(
        pixels(&result),
        fs::read(folder.join("render.png")).unwrap()
    );
    let mut paired = args.clone();
    paired["sampler"] = json!("paired");
    let before = pixels(&result);
    let shot = call("render", paired.clone());
    assert_eq!(shot["sampler"], "paired");
    assert_eq!(shot["sampling"]["total"], result["sampling"]["total"]);
    assert_ne!(before, pixels(&shot));
    assert_eq!(pixels(&shot), pixels(&call("render", paired)));
    args["sampler"] = json!("progressive");
    assert_ne!(pixels(&result), pixels(&call("render", args)));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn studio_preview_uses_each_variants_own_surface_finish() {
    let home = workspace();
    let render = |args: Value| -> Value {
        serde_json::from_str(&run(&home, &["render", "-"], &args.to_string())).unwrap()
    };
    let pixels = |v: &Value| fs::read(v["png"].as_str().unwrap()).unwrap();
    for backend in [
        "cpu",
        #[cfg(all(feature = "metal", target_os = "macos"))]
        "metal",
    ] {
        let variants = json!([{},{"materials":{"shell":{"roughness":0.45}}}]);
        let mut options = json!({"backend":backend,"width":112,"height":96,"samples":8,
            "sampler":"paired","denoise":"studio","variants":variants});
        let batch = render(options.clone());
        options.as_object_mut().unwrap().remove("variants");
        for i in 0..2 {
            options["changes"] = variants[i].clone();
            assert_eq!(pixels(&batch["shots"][i]), pixels(&render(options.clone())));
        }
    }
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn metal_discovery_matches_host_build() {
    let home = workspace();
    let catalog: Value = serde_json::from_str(&run(&home, &["help", "render"], "")).unwrap();
    let options = &catalog["tools"][0]["inputSchema"]["properties"]["backend"]["enum"];
    assert_eq!(
        options.as_array().unwrap().contains(&json!("metal")),
        cfg!(all(feature = "metal", target_os = "macos"))
    );
    fs::remove_dir_all(home).unwrap();
}

#[cfg(all(feature = "metal", target_os = "macos"))]
#[test]
fn metal_guides_variants_verification_and_delivery_without_node() {
    let home = workspace();
    let call = |name: &str, args: Value| -> Value {
        serde_json::from_str(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let mut scene: Value = serde_json::from_str(SCENE).unwrap();
    scene["materials"]["opal"] = json!({"kind":"glass","ior":2.417,"roughness":0.002,"color":"#aaddff","dispersion":0.04,"attenuationDistance":4});
    let mut options = json!({"backend":"metal","sampler":"split","width":96,"height":80,"samples":12,"sampleSeed":65535,"denoise":"guided"});
    let receipt = call(
        "replace",
        json!({"scene":scene,"base":1,"label":"Metal","deliver":options}),
    );
    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let manifest: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(manifest["request"]["backend"], "metal");
    let repeat = call("render", manifest["request"].clone());
    assert_eq!(repeat["backend"], "metal");
    assert_eq!(repeat["sampling"]["total"], 96 * 80 * 12);
    let pixels = |shot: &Value| fs::read(shot["png"].as_str().unwrap()).unwrap();
    let original = pixels(&repeat);
    assert_eq!(
        original,
        fs::read(path.parent().unwrap().join("render.png")).unwrap()
    );
    let mut paired = options.clone();
    paired["sampler"] = json!("paired");
    let before = pixels(&repeat);
    let shot = call("render", paired.clone());
    assert_eq!(shot["sampler"], "paired");
    assert_eq!(shot["sampling"]["total"], repeat["sampling"]["total"]);
    assert_ne!(before, pixels(&shot));
    assert_eq!(pixels(&shot), pixels(&call("render", paired)));
    options["denoise"] = json!("diffuse");
    let diffuse = call("render", options.clone());
    assert_eq!(diffuse["sampling"], repeat["sampling"]);
    assert_eq!(pixels(&diffuse), pixels(&call("render", options.clone())));
    options["denoise"] = json!(false);
    assert_ne!(original, pixels(&call("render", options.clone())));
    options["adaptive"] = json!(true);
    options["samples"] = json!(49);
    options["denoise"] = json!("robust");
    let variants = json!([{},{"materials":{"opal":{"color":"#ff8844"}}}]);
    let mut study = options.clone();
    study["variants"] = variants.clone();
    let result = call("render", study);
    assert_eq!(result["bvhBuilds"], 1);
    assert_ne!(pixels(&result["shots"][0]), pixels(&result["shots"][1]));
    for i in 0..2 {
        let mut single = options.clone();
        single["changes"] = variants[i].clone();
        let standalone = call("render", single);
        assert_eq!(standalone["sampling"]["maximum"], 49);
        assert_eq!(pixels(&result["shots"][i]), pixels(&standalone));
    }
    options["lighting"] = json!("studio");
    options["samples"] = json!(3);
    options["verify"] = json!({"width":112,"height":96,"samples":9});
    let verified = call("render", options);
    assert_eq!(verified["nativeTraces"], 9);
    assert_eq!(verified["bvhBuilds"], 1);
    assert_eq!(verified["shots"].as_array().unwrap().len(), 2);
    fs::remove_dir_all(home).unwrap();
}

#[cfg(feature = "web-export")]
#[test]
fn failed_game_save_discards_candidate_files_and_preserves_history() {
    let home = workspace();
    let before = run(&home, &["inspect", "{}"], "");
    let db = rusqlite::Connection::open(home.join("studio.sqlite")).unwrap();
    db.execute_batch("CREATE TRIGGER reject_game BEFORE INSERT ON revisions BEGIN SELECT RAISE(ABORT, 'simulated save failure'); END;").unwrap();
    // A header is sufficient for the writer. Browser parity exercises the real player.
    let player = home.join("player.wasm");
    fs::write(&player, b"\0asm\x01\0\0\0").unwrap();
    let scene: Value = serde_json::from_str(include_str!("../../examples/orchard.json")).unwrap();
    let replay: Value =
        serde_json::from_str(include_str!("../../examples/replays/orchard.json")).unwrap();
    let request =
        json!({"base":1,"label":"Game","scene":scene,"deliver":{"winningInputs":replay["inputs"]}});
    let save = || {
        Command::new(env!("CARGO_BIN_EXE_agentic3d"))
            .env("PATH", "")
            .env("AGENTIC3D_HOME", &home)
            .env("AGENTIC3D_WEB_PLAYER", &player)
            .args(["replace", &request.to_string()])
            .output()
            .unwrap()
    };
    let failed = save();
    assert!(!failed.status.success());
    assert!(String::from_utf8_lossy(&failed.stderr).contains("simulated save failure"));
    assert_eq!(fs::read_dir(home.join("exports")).unwrap().count(), 0);
    assert_eq!(run(&home, &["inspect", "{}"], ""), before);
    db.execute_batch("DROP TRIGGER reject_game").unwrap();
    drop(db);
    let result: Value = serde_json::from_slice(&save().stdout).unwrap();
    assert_eq!(result["revision"], 2);
    assert_eq!(result["frame"]["status"], "won");
    assert_eq!(fs::read_dir(home.join("exports")).unwrap().count(), 1);
    fs::remove_dir_all(home).unwrap();
}

#[cfg(feature = "web-export")]
#[test]
fn game_delivery_retimes_only_the_requested_action() {
    let home = workspace();
    let player = home.join("player.wasm");
    fs::write(&player, b"\0asm\x01\0\0\0").unwrap();
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/glide-relay.json")).unwrap();
    let replay: Value =
        serde_json::from_str(include_str!("../../examples/replays/glide-relay.json")).unwrap();
    run(
        &home,
        &["replace", "-"],
        &json!({"base":1,"label":"Initial","scene":scene}).to_string(),
    );
    let changes = json!({"parts":{"second":{"position":[32,23,0]}}});
    let request = json!({"base":2,"label":"Raise gate","changes":changes,"deliver":{"winningInputs":replay["inputs"]}});
    let save = |request: &Value| {
        Command::new(env!("CARGO_BIN_EXE_agentic3d"))
            .env("PATH", "")
            .env("AGENTIC3D_HOME", &home)
            .env("AGENTIC3D_WEB_PLAYER", &player)
            .args(["edit", &request.to_string()])
            .output()
            .unwrap()
    };
    let failed = save(&request);
    assert!(String::from_utf8_lossy(&failed.stderr).contains("Expected win, got lost"));
    let mut edit = request;
    for bad in [
        json!({"from":400,"through":410,"press":2}),
        json!({"from":330,"through":470,"press":2,"rule":0}),
        json!({"from":1,"through":500,"press":2}),
        json!(null),
    ] {
        edit["deliver"]["retime"] = bad;
        assert!(!save(&edit).status.success());
    }
    assert!(!home.join("exports").exists());
    edit["deliver"]["retime"] = json!({"from":330,"through":470,"press":2,"hold":8});
    let receipt: Value = serde_json::from_slice(&save(&edit).stdout).unwrap();
    assert_eq!(receipt["revision"], 3);
    assert_eq!(receipt["timing"]["selected"], 350);
    let controls: Value =
        serde_json::from_slice(&fs::read(receipt["replay"].as_str().unwrap()).unwrap()).unwrap();
    let expected:Value=serde_json::from_str(&run(&home,&["time_action","-"],&json!({"revision":3,"inputs":replay["inputs"],"from":330,"through":470,"press":2,"hold":8}).to_string())).unwrap();
    assert_eq!(controls, expected["replay"]);
    let timed: Value = serde_json::from_str(&run(
        &home,
        &["time_action", "-"],
        &json!({"revision":3,"inputs":"base","from":330,"through":470,"press":2,"hold":8})
            .to_string(),
    ))
    .unwrap();
    assert_eq!(timed["inputsRevision"], 3);
    assert_eq!(timed["replay"], controls);
    assert_eq!(receipt["timing"]["shared"], expected["shared"]);
    let outcome: Value = serde_json::from_str(&run(
        &home,
        &["replay_game", "-"],
        &json!({"revision":3,"inputs":controls["inputs"]}).to_string(),
    ))
    .unwrap();
    assert_eq!(outcome["status"], "won");
    assert_eq!(outcome["ticks"], receipt["frame"]["ticks"]);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn finite_beams_score_switchline_and_detect_complete_crossings() {
    let home = workspace();
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/switchline.json")).unwrap();
    let tape: Value =
        serde_json::from_str(include_str!("../../examples/replays/switchline.json")).unwrap();
    let play = |source: &Value, inputs: Value| -> Value {
        serde_json::from_str(&run(
            &home,
            &["replay_game", "-"],
            &json!({"scene":source,"inputs":inputs}).to_string(),
        ))
        .unwrap()
    };
    let result = play(&scene, tape["inputs"].clone());
    assert_eq!(result["status"], "won");
    let scores: Vec<_> = result["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["type"] == "score")
        .map(|e| e["tick"].as_u64().unwrap())
        .collect();
    assert_eq!(scores, [34, 214, 394]);
    let lost = play(&scene, json!([{"x":1,"y":0,"ticks":200}]));
    assert_eq!(lost["status"], "lost");
    assert_eq!(lost["score"], 1);

    // Two bodies cross a beam completely within one integration interval.
    let mut fast = scene.clone();
    fast["parts"] = json!({});
    fast["physics"] = json!({"backend":"native","dt":0.01,"gravity":[0,0,0],"bodies":{}});
    fast["game"] = json!({"mode":"sandbox","player":"early","goal":2,"instructions":"Cross the beam","entities":{},"rules":[]});
    for (name, x, y) in [("late", -7, 3), ("early", -3, -3)] {
        fast["parts"][name] =
            json!({"shape":"sphere","material":"white","position":[x,y,0],"dimensions":[2,2,2]});
        fast["physics"]["bodies"][name] =
            json!({"shape":"sphere","type":"dynamic","velocity":[1000,0,0]});
        fast["game"]["rules"].as_array_mut().unwrap().push(json!({"on":{"type":"rayTransit","query":{"origin":[0,-8,0],"direction":[0,4,0],"maxDistance":16},"target":name},"actions":[{"type":"score","amount":1}]}));
    }
    let tick = json!([{"x":0,"y":0,"ticks":1}]);
    assert_eq!(play(&fast, tick.clone())["score"], 2);
    fast["game"]["rules"][0]["on"]["query"]["maxDistance"] = json!(8);
    assert_eq!(play(&fast, tick)["score"], 1);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn numeric_pointer_updates_validate_before_commit_and_preserve_undo() {
    let home = workspace();
    let inspect = || serde_json::from_str::<Value>(&run(&home, &["inspect", "{}"], "")).unwrap();
    let edit = |base: u32, changes: Value| {
        let message = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"edit","arguments":{
            "base":base,"label":"Adjust","changes":changes,"select":["/camera/eye/2","/camera/span"]
        }}});
        let reply: Value = serde_json::from_str(&run(&home, &[], &message.to_string())).unwrap();
        reply["result"].clone()
    };
    let original = inspect();
    let too_many: serde_json::Map<String, Value> = (0..33)
        .map(|i| (format!("/camera/eye/{i}"), json!(1)))
        .collect();
    for invalid in [
        json!({}),
        json!([]),
        json!(too_many),
        json!({"/camera/eye/02":1}),
        json!({"/camera/eye/+2":1}),
        json!({"/camera/eye/3":1}),
        json!({"/camera/eye":2}),
        json!({"/name":1}),
        json!({"/camera/span":-1}),
        json!({"/version":1}),
        json!({"/camera/span":"14"}),
        json!({"/camera/span":null}),
        json!({"/camera/eye/2":11,"/camera/bad~2":1}),
        json!({"camera/span":1}),
        json!({"/camera/eye/2":11,"/camera/missing":1}),
    ] {
        assert_eq!(
            edit(1, json!({"set":invalid}))["isError"],
            true,
            "{invalid}"
        );
    }
    assert_eq!(inspect(), original);
    let changes = json!({"set":{"/camera/eye/2":19,"/camera/span":21},"camera":{"eye":[7,-30,11]}});
    let reply = edit(1, changes.clone());
    let saved: Value = serde_json::from_str(reply["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        saved,
        json!({"revision":2,"fields":{"/camera/eye/2":{"value":19},"/camera/span":{"value":21}}})
    );
    let mut expected = original["scene"].clone();
    expected["camera"]["eye"] = json!([7, -30, 19]);
    expected["camera"]["span"] = json!(21);
    assert_eq!(inspect()["scene"], expected);
    assert_eq!(edit(1, changes)["isError"], true);
    run(
        &home,
        &["restore", "-"],
        r#"{"base":2,"revision":1,"label":"Undo"}"#,
    );
    assert_eq!(inspect()["scene"], original["scene"]);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn search_resolves_shared_procedural_assets_and_bounds_controls() {
    let home = workspace();
    let cli = |cmd: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[cmd, "-"], &args.to_string())).unwrap()
    };
    let mut scene = cli("inspect", json!({}))["scene"].clone();
    let sections: Vec<_> = (0..40)
        .map(|z| json!({"z":z,"profile":[[0,0],[3,0],[0,3]]}))
        .collect();
    scene["shapes"] = json!({"taper":{"kind":"loft","sections":sections},"grip":{"kind":"roundedBox","radius":0.1}});
    scene["parts"] = json!({
        "left":{"shape":"procedural","material":"base","asset":"taper"},
        "right":{"shape":"procedural","material":"shell","asset":"taper"},
        "handle":{"shape":"procedural","material":"base","asset":"grip","position":[0,0,0],"dimensions":[1,1,1]}
    });
    let saved = cli("replace", json!({"base":1,"label":"Shared","scene":scene}));
    let loft = cli("inspect", json!({"find":"LofT"}));
    assert_eq!(loft["total"], 2);
    assert_eq!(loft["parts"]["left"]["kind"], "loft");
    assert_eq!(loft["parts"]["right"]["asset"], "taper");
    assert_eq!(loft, cli("inspect", json!({"find":"TAPER"})));
    assert_eq!(loft["moreControls"], true);
    let controls = loft["controls"].as_object().unwrap();
    assert_eq!(controls.len(), 32);
    for (path, value) in controls {
        assert_eq!(Some(value), saved["scene"].pointer(path));
    }
    let key = "/shapes/taper/sections/2/z";
    assert_eq!(controls[key], 2);
    let grip = cli("inspect", json!({"find":"handle"}));
    assert_eq!(grip["controls"]["/shapes/grip/radius"], 0.1);
    assert!(grip.get("moreControls").is_none());
    let edited = cli(
        "edit",
        json!({"base":2,"label":"Adjust","changes":{"set":{(key):2.5}},"select":[key]}),
    );
    assert_eq!(edited["fields"][key]["value"], 2.5);
    assert_eq!(
        cli("inspect", json!({"find":"right"}))["controls"][key],
        2.5
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn local_shape_and_finish_resolve_before_shared_changes() {
    let home = workspace();
    let call = |cmd: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[cmd, "-"], &args.to_string())).unwrap()
    };
    let scene: Value = serde_json::from_str(include_str!("../../examples/openwork.json")).unwrap();
    let original =
        call("replace", json!({"base":1,"label":"Pendant","scene":scene}))["scene"].clone();
    assert_eq!(
        call("inspect", json!({"find":"star0Seat"}))["shapePartCounts"]["seat"],
        12
    );
    for changes in [
        json!({"parts":{"star0":{"asset":{"copyAs":"brilliant"}}}}),
        json!({"parts":{"star0":{"asset":{"copyAs":"bad name"}}}}),
        json!({"parts":{"star0":{"asset":{"copyAs":"a","kind":"lathe"}}}}),
        json!({"parts":{"star0":{"asset":{"copyAs":"a"},"shape":"mesh"}}}),
        json!({"parts":{"star0":{"asset":{"copyAs":"a","cut":"unknown"}}}}),
        json!({"parts":{"star0":{"asset":{"copyAs":"a"}},"star1":{"asset":{"copyAs":"a"}}}}),
        json!({"parts":{"star0":{"asset":{"copyAs":"a"}}},"shapes":{"a":{"kind":"diamond"}}}),
        json!({"parts":{"missing":{"asset":{"copyAs":"a"}}}}),
    ] {
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"edit","arguments":{"base":2,"label":"invalid","changes":changes}}});
        let reply: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
        assert_eq!(reply["result"]["isError"], true, "{changes}");
    }
    let changes = json!({"shapes":{"brilliant":{"tableRatio":0.6}},
        "parts":{"star0":{"asset":{"copyAs":"custom","cut":"oval"},"material":{"copyAs":"pink","color":"#ffc7df"}}},
        "set":{"/shapes/custom/crownAngle":34}});
    let preview = call("export_glb", json!({"changes":changes}));
    assert_eq!(call("inspect", json!({}))["scene"], original);
    let saved = call("edit", json!({"base":2,"label":"Local","changes":changes}));
    let mut expected = original.clone();
    expected["shapes"]["custom"] = original["shapes"]["brilliant"].clone();
    expected["shapes"]["custom"]["cut"] = json!("oval");
    expected["shapes"]["custom"]["crownAngle"] = json!(34);
    expected["shapes"]["brilliant"]["tableRatio"] = json!(0.6);
    expected["materials"]["pink"] = original["materials"]["ice"].clone();
    expected["materials"]["pink"]["color"] = json!("#ffc7df");
    expected["parts"]["star0"]["asset"] = json!("custom");
    expected["parts"]["star0"]["material"] = json!("pink");
    assert_eq!(saved["scene"], expected);
    let export = call("export_glb", json!({"revision":3}));
    assert_eq!(
        fs::read(preview["asset"].as_str().unwrap()).unwrap(),
        fs::read(export["asset"].as_str().unwrap()).unwrap()
    );
    assert_eq!(
        call("restore", json!({"base":3,"revision":2,"label":"Undo"}))["scene"],
        original
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn verified_copy_receipts_exclude_unrelated_writes() {
    let home = workspace();
    let call = |cmd: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[cmd, "-"], &args.to_string())).unwrap()
    };
    let scene: Value = serde_json::from_str(include_str!("../../examples/openwork.json")).unwrap();
    call(
        "replace",
        json!({"base":1,"label":"Original","scene":scene,"select":[]}),
    );
    let shape = json!({"asset":{"copyAs":"soloSeat","bevel":0.18}});
    let saved = call(
        "edit",
        json!({"base":2,"label":"Edge","changes":{"parts":{"star0Seat":shape}},
        "select":[],"deliver":{"width":64,"height":64,"samples":1}}),
    );
    assert_eq!(
        saved["verifiedCopies"],
        json!([{"part":"star0Seat","field":"asset","from":"seat","to":"soloSeat","overrides":{"bevel":0.18}}])
    );
    let diff = call("inspect", json!({"compareTo":2}));
    assert!(diff.get("scene").is_none());
    assert_eq!(
        diff["sceneDiff"],
        json!({"complete":true,"fields":{"/parts/star0Seat/asset":["seat","soloSeat"]},"newDefinitions":[{"part":"star0Seat","field":"asset","from":"seat","to":"soloSeat","fields":{"/bevel":[0.43,0.18]}}]})
    );
    let local = json!({"asset":{"copyAs":"spot","cut":"oval"},"material":{"copyAs":"pink","color":"#ffc7df"}});
    let saved = call(
        "edit",
        json!({"base":3,"label":"Gem","changes":{"parts":{"star0":local}},"select":[]}),
    );
    assert_eq!(saved["verifiedCopies"].as_array().unwrap().len(), 2);
    let mixed = call(
        "edit",
        json!({"base":4,"label":"Additional","changes":{"parts":{
        "star1Seat":{"asset":{"copyAs":"otherSeat","bevel":0.18},"position":[0,0,1]}
    }},"select":[]}),
    );
    assert!(mixed.get("verifiedCopies").is_none());
    let mixed_diff = call(
        "inspect",
        json!({"compareTo":2,"find":"star1Seat","select":["/shapes/soloSeat/bevel"]}),
    );
    assert_eq!(mixed_diff["sceneDiff"]["complete"], true);
    assert_eq!(
        mixed_diff["sceneDiff"]["newDefinitions"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    assert!(mixed_diff["sceneDiff"]["fields"]["/parts/star1Seat/position/0"].is_array());
    assert_eq!(
        mixed_diff["fields"]["/shapes/soloSeat/bevel"]["value"],
        0.18
    );
    let original: Value = serde_json::from_str(SCENE).unwrap();
    call(
        "replace",
        json!({"base":5,"label":"Lamp","scene":original,"select":[]}),
    );
    let report = call("inspect", json!({"compareTo":5}));
    let diff = &report["sceneDiff"];
    assert_eq!(diff["complete"], false);
    assert!(diff["changedRoots"]
        .as_array()
        .unwrap()
        .contains(&json!("/parts")));
    assert!(diff.get("fields").is_none());
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn compare_deliveries_checks_pixels_and_matches_the_saved_crop() {
    let home = workspace();
    let save = |base, color: &str, samples| {
        let args = json!({"base":base,"label":"Finish","changes":{"materials":{"shell":{"color":color}}},"deliver":{"width":111,"height":83,"samples":samples}});
        serde_json::from_str::<Value>(&run(&home, &["edit", "-"], &args.to_string())).unwrap()
    };
    let compare = |args: Value| {
        let line = json!({"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":"renders","arguments":args}});
        let response: Value = serde_json::from_str(&run(&home, &[], &line.to_string())).unwrap();
        response["result"].clone()
    };
    let a = save(1, "#3399aa", 2);
    let b = save(2, "#ffaabb", 2);
    let result = compare(json!({"compareTo":2}));
    assert_eq!(result["content"][1]["type"], "image");
    let receipt: Value =
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
    let decode = |p: &Path| {
        let bytes = fs::read(p).unwrap();
        let mut reader = png::Decoder::new(bytes.as_slice()).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size()];
        reader.next_frame(&mut pixels).unwrap();
        pixels
    };
    let input = |v: &Value| Path::new(v["manifest"].as_str().unwrap()).with_file_name("render.png");
    let sources = [decode(&input(&a)), decode(&input(&b))];
    let n = sources[0]
        .chunks_exact(4)
        .zip(sources[1].chunks_exact(4))
        .filter(|(x, y)| x != y)
        .count();
    assert!(n > 0);
    assert_eq!(receipt["changedPixels"], n);
    assert_eq!(
        receipt["sceneDiff"]["fields"],
        json!({"/materials/shell/color":["#3399aa","#ffaabb"]})
    );
    let crop = decode(Path::new(receipt["png"].as_str().unwrap()));
    let x = receipt["crop"]["x"].as_u64().unwrap() as usize;
    let y = receipt["crop"]["y"].as_u64().unwrap() as usize;
    for (i, pixel) in crop.chunks_exact(4).enumerate() {
        let src = 4 * ((y + i / 512 / 4) * 111 + x + i % 256 / 4);
        assert_eq!(pixel, &sources[(i % 512) / 256][src..src + 4]);
    }
    let rerender = compare(json!({"compareTo":2,"detailSamples":2,"inline":false}));
    assert_eq!(rerender["content"].as_array().unwrap().len(), 1);
    let detail: Value =
        serde_json::from_str(rerender["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(detail["crop"], receipt["crop"]);
    assert_eq!(detail["detailSamples"], 2);
    let sharp = decode(Path::new(detail["png"].as_str().unwrap()));
    assert_eq!(sharp.len(), crop.len());
    assert_ne!(sharp, crop);
    assert_eq!(compare(json!({"detailSamples":2}))["isError"], true);
    assert_eq!(
        compare(json!({"compareTo":2,"detailSamples":129}))["isError"],
        true
    );
    assert_eq!(
        compare(json!({"compareTo":2,"detailSamples":0}))["isError"],
        true
    );
    assert_eq!(fs::read_dir(home.join("renders")).unwrap().count(), 2);
    let image = |args: Value| {
        let reply = compare(args);
        let value: Value =
            serde_json::from_str(reply["content"][0]["text"].as_str().unwrap()).unwrap();
        decode(Path::new(value["png"].as_str().unwrap()))
    };
    let full = image(json!({"compareTo":2,"layout":"full"}));
    assert_eq!(full.len(), 512 * 83 * 4);
    for side in 0..2 {
        for (y, row) in sources[side].chunks_exact(111 * 4).enumerate() {
            let start = 4 * (512 * y + side * 256 + 72);
            assert_eq!(&full[start..start + row.len()], row);
        }
    }
    let both = image(json!({"compareTo":2,"layout":"both"}));
    assert_eq!(both, [full, crop].concat());
    for args in [
        json!({"layout":"both"}),
        json!({"compareTo":2,"layout":"full","detailSamples":4}),
        json!({"compareTo":2,"layout":"other"}),
    ] {
        assert_eq!(compare(args)["isError"], true);
    }
    save(3, "#ffaabb", 2);
    let same = compare(json!({"compareTo":3}));
    assert_eq!(same["content"].as_array().unwrap().len(), 1);
    let meta: Value = serde_json::from_str(same["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(meta["changedPixels"], 0);
    assert!(meta.get("png").is_none());
    let control = image(json!({"compareTo":3,"layout":"both"}));
    assert_eq!(control.len(), 512 * (83 + 256) * 4);
    for row in control.chunks_exact(2048) {
        assert_eq!(row[..1024], row[1024..]);
    }
    save(4, "#ffaabb", 3);
    for args in [
        json!({"compareTo":4}),
        json!({"compareTo":5}),
        json!({"compareTo":1}),
        json!({"compareTo":2,"includeScene":true}),
    ] {
        assert_eq!(compare(args)["isError"], true);
    }
    fs::write(input(&a), b"bad").unwrap();
    let failed = compare(json!({"compareTo":2,"revision":3}));
    assert!(failed["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("checksum mismatch"));
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn restore_paths_preserve_approved_fields_history_and_atomicity() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let original = call("inspect", json!({}))["scene"].clone();
    let draft=call("edit",json!({"base":1,"label":"Draft","changes":{"camera":{"span":77},"parts":{"stem":{"material":{"copyAs":"enamel","color":"#115577"}}}}}))["scene"].clone();
    let reject = |options: Value| {
        let mut args = json!({"base":2,"revision":1,"label":"Invalid","deliver":{"width":64,"height":64,"samples":1}});
        args.as_object_mut()
            .unwrap()
            .extend(options.as_object().unwrap().clone());
        let request = json!({"jsonrpc":"2.0","method":"tools/call","id":1,"params":{"name":"restore","arguments":args}});
        let reply: Value = serde_json::from_str(&run(&home, &[], &request.to_string())).unwrap();
        assert_eq!(reply["result"]["isError"], true, "{args}");
    };
    for bad in [
        json!([]),
        json!([""]),
        json!(["/camera", "/camera/span"]),
        json!(["/camera/span", "/camera/span"]),
        json!(["/version"]),
        json!(["/generator"]),
        json!(["/camera/missing"]),
        json!(["/camera/eye/01"]),
        json!(["/camera/eye/-"]),
        json!(["/camera/eye/3"]),
        json!(["/foo~2"]),
        json!(vec!["/camera"; 33]),
    ] {
        reject(json!({"only":bad}))
    }
    reject(json!({"keep":["/camera"],"only":["/parts"]}));
    reject(json!({"keep":["/parts/stem/material"]}));
    assert_eq!(call("inspect", json!({}))["revision"], 2);
    assert_eq!(call("renders", json!({})), json!([]));
    let mut expected = draft.clone();
    expected["camera"] = original["camera"].clone();
    let fixed = call(
        "restore",
        json!({"base":2,"revision":1,"label":"Correct camera","only":["/camera/span"]}),
    );
    assert_eq!(fixed["scene"], expected);
    assert_eq!(fixed["verifiedChanges"]["/camera/span"][0], 77);
    let undo = call("restore", json!({"base":3,"revision":2,"label":"Undo"}));
    assert_eq!(undo["scene"], draft);
    let result = call(
        "restore",
        json!({"base":4,"revision":1,"label":"Approved","keep":["/parts/stem/material","/materials/enamel"],"deliver":{"width":64,"height":64,"samples":1}}),
    );
    assert_eq!(result["verifiedSha256"], true);
    assert_eq!(call("inspect", json!({}))["scene"], expected);
    assert_eq!(call("inspect", json!({"revision":1}))["scene"], original);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn restored_deleted_component_reappears_in_saved_diff() {
    let home = workspace();
    let call = |name: &str, args: Value| {
        serde_json::from_str::<Value>(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let original = call("inspect", json!({}))["scene"].clone();
    call(
        "edit",
        json!({"base":1,"label":"Draft","changes":{"parts":{"stem":null},"camera":{"span":78}}}),
    );
    let diff = call("inspect", json!({"compareTo":1}));
    assert_eq!(diff["sceneDiff"]["removed"], json!(["/parts/stem"]));
    let saved = call(
        "restore",
        json!({"base":2,"revision":1,"label":"Fix","only":diff["sceneDiff"]["removed"]}),
    );
    assert_eq!(saved["scene"]["parts"], original["parts"]);
    assert_eq!(saved["scene"]["camera"]["span"], 78);
    assert_eq!(
        call("inspect", json!({"compareTo":2}))["sceneDiff"]["added"],
        json!(["/parts/stem"])
    );
    fs::remove_dir_all(home).unwrap();
}

#[cfg(all(feature = "metal", target_os = "macos"))]
#[test]
fn metal_reuses_matching_geometry_and_rebuilds_on_same_size_edits() {
    let home = workspace();
    let request = |changes: Value| {
        mcp_call(
            "render",
            json!({
                "backend":"metal","width":80,"height":64,"samples":4,"sampler":"split",
                "inline":false,"changes":changes,
                "variants":[{},{"materials":{"opal":{"color":"#22aaff"}}}]
            }),
        )
    };
    let moved = json!({"parts":{"stem":{"position":[4,0,-2.6]}}});
    let requests = vec![
        request(json!({})),
        request(json!({"camera":{"span":26}})),
        request(moved.clone()),
        request(moved),
        request(json!({})),
    ];
    let replies = mcp_results(&home, &[], requests);
    assert_eq!(replies.len(), 5);
    let mut frames = Vec::new();
    for (reply, builds) in replies.iter().zip([1, 0, 1, 0, 1]) {
        let result = mcp_payload(reply);
        assert_eq!(result["bvhBuilds"], builds);
        frames.push(fs::read(result["shots"][0]["png"].as_str().unwrap()).unwrap());
    }
    assert_ne!(frames[0], frames[1]);
    assert_ne!(frames[0], frames[2]);
    assert_eq!(frames[2], frames[3]);
    assert_eq!(frames[0], frames[4]);
    fs::remove_dir_all(home).unwrap();
}

#[cfg(feature = "web-export")]
#[test]
fn game_edits_reuse_only_the_verified_base_controls() {
    let home = workspace();
    let player = home.join("player.wasm");
    fs::write(&player, b"\0asm\x01\0\0\0").unwrap();
    let scene: Value =
        serde_json::from_str(include_str!("../../examples/switchline.json")).unwrap();
    let replay: Value =
        serde_json::from_str(include_str!("../../examples/replays/switchline.json")).unwrap();
    run(
        &home,
        &["replace", "-"],
        &json!({"base":1,"label":"Initial","scene":scene}).to_string(),
    );
    let save = |base: i64, y: f64, inputs: Value| {
        let request = json!({"base":base,"label":"Move","changes":{"parts":{"hazard1":{"position":[0,y,4]}}},"deliver":{"winningInputs":inputs,"retime":"turn"}});
        Command::new(env!("CARGO_BIN_EXE_agentic3d"))
            .env("PATH", "")
            .env("AGENTIC3D_HOME", &home)
            .env("AGENTIC3D_WEB_PLAYER", &player)
            .args(["edit", &request.to_string()])
            .output()
            .unwrap()
    };
    assert!(
        String::from_utf8_lossy(&save(2, -0.5, json!("base")).stderr).contains("no verified win")
    );
    assert!(!home.join("exports").exists());
    let wins = || -> Value {
        serde_json::from_str(&run(
            &home,
            &["history", r#"{"winsOnly":true,"limit":1}"#],
            "",
        ))
        .unwrap()
    };
    assert_eq!(wins(), json!([]));
    let first: Value =
        serde_json::from_slice(&save(2, -0.5, replay["inputs"].clone()).stdout).unwrap();
    assert_eq!(first["timing"]["shift"], -16);
    fs::remove_file(first["replay"].as_str().unwrap()).unwrap();
    let next: Value = serde_json::from_slice(&save(3, 1., json!("base")).stdout).unwrap();
    assert_eq!(next["inputsRevision"], 3);
    assert_eq!(next["revision"], 4);
    assert_eq!(next["timing"]["shift"], -3);
    assert_eq!(next["frame"]["status"], "won");
    run(
        &home,
        &["restore", "-"],
        &json!({"base":4,"revision":2,"label":"Undo"}).to_string(),
    );
    assert!(
        String::from_utf8_lossy(&save(5, -0.5, json!("base")).stderr).contains("no verified win")
    );
    assert_eq!(fs::read_dir(home.join("exports")).unwrap().count(), 2);
    // An older revision remains independently playable after restore and replay deletion.
    let replayed: Value = serde_json::from_str(&run(
        &home,
        &["replay_game", "-"],
        r#"{"revision":3,"inputs":"base"}"#,
    ))
    .unwrap();
    assert_eq!(replayed["inputsRevision"], 3);
    assert_eq!(replayed["status"], "won");
    assert_eq!(replayed["ticks"], first["frame"]["ticks"]);
    let regenerated = Command::new(env!("CARGO_BIN_EXE_agentic3d"))
        .env("AGENTIC3D_HOME", &home)
        .env("AGENTIC3D_WEB_PLAYER", &player)
        .args(["export_game", r#"{"revision":3,"winningInputs":"base"}"#])
        .output()
        .unwrap();
    let exported: Value = serde_json::from_slice(&regenerated.stdout).unwrap();
    assert_eq!(exported["inputsRevision"], 3);
    assert_eq!(exported["sha256"], first["sha256"]);
    assert_eq!(exported["frame"], first["frame"]);
    assert_eq!(wins()[0]["revision"], 4);
    assert_eq!(wins()[0]["verifiedWin"], true);
    let results = mcp_results(
        &home,
        &["mcp", "--index", "history"],
        vec![
            mcp_call(
                "invoke",
                json!({"tool":"history","args":{"winsOnly":true,"limit":1}}),
            ),
            mcp_call(
                "invoke",
                json!({"tool":"history","args":{"winsOnly":"true"}}),
            ),
            mcp_call("invoke", json!({"tool":"history","args":{"limit":3}})),
        ],
    );
    assert_eq!(mcp_payload(&results[0]), wins());
    assert_eq!(results[1]["isError"], true);
    let history = mcp_payload(&results[2]);
    assert!(history[0].get("verifiedWin").is_none());
    assert_eq!(history[1]["verifiedWin"], true);
    assert_eq!(history[2]["verifiedWin"], true);
    for bad in [
        json!({"revision":2}),
        json!({"revision":7}),
        json!({"revision":3,"extra":1}),
        json!({"revision":0}),
        json!({}),
    ] {
        assert!(!save(5, 1., bad).status.success());
    }
    let older: Value = serde_json::from_slice(&save(5, 1., json!({"revision":3})).stdout).unwrap();
    assert_eq!(older["inputsRevision"], 3);
    assert_eq!(older["revision"], 6);
    assert_eq!(older["timing"]["shift"], -3);
    assert_eq!(wins()[0]["revision"], 6);
    assert_eq!(fs::read_dir(home.join("exports")).unwrap().count(), 4);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn indexed_edit_example_runs_as_printed_and_respects_scope() {
    let home = workspace();
    let index = |tool: &str| -> String {
        let help: Value =
            serde_json::from_str(&run(&home, &["help", "--index", tool], "")).unwrap();
        help["commands"].as_str().unwrap().to_owned()
    };
    assert!(!index("inspect").contains("edit merges"));
    let hint = index("edit");
    let example = hint
        .split_once("e.g. ")
        .unwrap()
        .1
        .split_once(". Add deliver")
        .unwrap()
        .0;
    let mut scene: Value = serde_json::from_str(SCENE).unwrap();
    scene["parts"]["arm"] = scene["parts"]["stem"].clone();
    run(
        &home,
        &["replace", "-"],
        &json!({"base":1,"label":"Fixture","scene":scene}).to_string(),
    );
    run(&home, &["edit", "-"], example);
    let saved: Value = serde_json::from_str(&run(&home, &["inspect", "{}"], "")).unwrap();
    scene["parts"]["arm"]["position"] = json!([1, 2, 3]);
    assert_eq!(saved["scene"], scene);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn rebuild_animation_bundle_after_deleting_all_outputs() {
    let home = workspace();
    let call = |name: &str, args: Value| -> Value {
        serde_json::from_str(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let manifest = |v: &Value| -> Value {
        serde_json::from_slice(&fs::read(v["manifest"].as_str().unwrap()).unwrap()).unwrap()
    };
    let scene: Value = serde_json::from_str(include_str!("../../examples/animation.json")).unwrap();
    let settings = json!({"time":2,"motion":{"fps":24},"sampleSeed":31,"width":96,"height":64,"samples":2,"sampler":"paired"});
    let first = call(
        "replace",
        json!({"base":1,"label":"Shot","scene":scene,"deliver":settings}),
    );
    assert!(first.get("_request").is_none());
    let original = manifest(&first);
    fs::remove_dir_all(home.join("renders")).unwrap();
    let rows = call("history", json!({}));
    assert_eq!(rows[0]["renderSettings"], true);
    assert!(rows[1].get("renderSettings").is_none());
    let again = manifest(&call("render", json!({"revision":2,"settingsFrom":2})));
    assert_eq!(again, original);
    assert_eq!(call("history", json!({})), rows);
    let changed = manifest(&call(
        "edit",
        json!({"base":2,"label":"New pose","changes":{"name":"New pose"},"deliver":{"settingsFrom":2,"time":4,"width":108}}),
    ));
    assert_eq!(changed["request"]["motion"]["fps"], 24);
    assert_eq!(changed["request"]["width"], 108);
    assert_eq!(changed["request"]["time"], 4);
    assert_ne!(
        changed["sha256"]["render.png"],
        original["sha256"]["render.png"]
    );
    fs::remove_dir_all(home.join("renders")).unwrap();
    let lost = mcp_results(
        &home,
        &["mcp"],
        vec![
            mcp_call("render", json!({"settingsFrom":1})),
            mcp_call("render", json!({"settingsFrom":2,"bundle":false})),
            mcp_call(
                "edit",
                json!({"base":3,"changes":{"name":"No"},"label":"Bad","deliver":{"settingsFrom":999}}),
            ),
        ],
    );
    for reply in lost {
        assert_eq!(reply["isError"], true);
    }
    assert!(!home.join("renders").exists());
    assert_eq!(
        manifest(&call("render", json!({"settingsFrom":3}))),
        changed
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn preview_expands_before_render_and_persists_concrete_options() {
    let home = workspace();
    let call = |name: &str, args: Value| -> Value {
        serde_json::from_str(&run(&home, &[name, "-"], &args.to_string())).unwrap()
    };
    let manifest = |v: &Value| -> Value {
        serde_json::from_slice(&fs::read(v["manifest"].as_str().unwrap()).unwrap()).unwrap()
    };
    let pixels = |v: &Value| fs::read(v["png"].as_str().unwrap()).unwrap();
    let shortcut = call("render", json!({"preview":true}));
    let original = pixels(&shortcut);
    let explicit = call(
        "render",
        json!({"width":320,"height":240,"samples":16,"sampler":"paired","denoise":"smooth"}),
    );
    assert_eq!(original, pixels(&explicit));
    let saved = call(
        "replace",
        json!({"base":1,"label":"Lamp","scene":serde_json::from_str::<Value>(SCENE).unwrap(),"deliver":{"preview":true,"width":120,"samples":3,"denoise":false}}),
    );
    let first = manifest(&saved);
    let request = &first["request"];
    assert!(request.get("preview").is_none());
    assert_eq!(request["width"], 120);
    assert_eq!(request["height"], 240);
    assert_eq!(request["samples"], 3);
    assert_eq!(request["denoise"], false);
    assert_eq!(request["sampler"], "paired");
    assert_eq!(first, manifest(&call("render", json!({"settingsFrom":2}))));
    let revised = manifest(&call(
        "render",
        json!({"settingsFrom":2,"preview":true,"height":96}),
    ));
    assert_eq!(revised["request"]["width"], 320);
    assert_eq!(revised["request"]["height"], 96);
    assert_eq!(revised["request"]["denoise"], "smooth");
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn scaled_pick_rejects_conflicts_without_publishing() {
    let home = workspace();
    let shot = preview_call(&home, "render", json!({"width":72,"height":64,"samples":1}));
    let before = preview_call(&home, "renders", json!({}));
    let mut calls = vec![mcp_call(
        "edit",
        json!({"base":1,"label":"Invalid","changes":{"name":"Bad"},"deliver":{"scale":2}}),
    )];
    for deliver in [
        json!({"scale":0}),
        json!({"scale":1.5}),
        json!({"scale":64}),
        json!({"scale":2,"settingsFrom":1}),
        json!({"scale":2,"preview":true}),
        json!({"scale":2,"width":128}),
        json!({"scale":2,"height":128}),
        json!({"scale":2,"bogus":true}),
    ] {
        calls.push(mcp_call("replace",json!({"base":1,"label":"Invalid","scene":{"renderId":shot["renderId"]},"deliver":deliver})));
    }
    let count = calls.len();
    let results = mcp_results(&home, &[], calls);
    assert_eq!(results.len(), count);
    for result in results {
        assert_eq!(result["isError"], true, "{result}");
    }
    assert_eq!(before, preview_call(&home, "renders", json!({})));
    assert_eq!(preview_call(&home, "inspect", json!({}))["revision"], 1);
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn combined_reviews_retrace_primary_settings_and_only_take_requested_paths() {
    let home = workspace();
    let call = |name, args| preview_call(&home, name, args);
    let picked = selected_preview(&home);
    let donor = call(
        "render",
        json!({"width":80,"height":64,"samples":1,"changes":{"exposure":1,"lights":{"key":{"power":350}}}}),
    );
    let combined = json!({"renderId":picked["id"],"take":{"renderId":donor["renderId"],"only":["/lights/key/power"]}});
    for paths in [
        json!([]),
        json!(["/lights", "/lights/key"]),
        json!(["/missing"]),
        json!(["/version"]),
    ] {
        let mut bad = combined.clone();
        bad["take"]["only"] = paths;
        reject_preview(&home, 1, bad);
    }
    let mut bad = combined.clone();
    bad["take"]["renderId"] = json!("r2-1-2-3");
    reject_preview(&home, 1, bad);
    let mut bad = combined.clone();
    bad["take"]["extra"] = json!(1);
    reject_preview(&home, 1, bad);
    let file = Path::new(donor["png"].as_str().unwrap());
    let bytes = fs::read(file).unwrap();
    fs::write(file, b"damaged").unwrap();
    reject_preview(&home, 1, combined.clone());
    fs::write(file, bytes).unwrap();
    let receipt = call(
        "replace",
        json!({"base":1,"label":"Mix","scene":combined,"deliver":{}}),
    );
    assert_eq!(
        receipt["renderSettings"],
        json!({"width":96,"height":80,"samples":4,"sampleSeed":9,
        "backend":"cpu","sampler":"random","adaptive":false,"denoise":false,"toneMapping":"standard"})
    );
    assert!(receipt.get("_request").is_none());
    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let mut expected = picked["scene"].clone();
    expected["lights"]["key"]["power"] = json!(350);
    assert_eq!(call("inspect", json!({}))["scene"], expected);
    assert!(receipt.get("reusedRenderId").is_none());
    let png = fs::read(path.with_file_name("render.png")).unwrap();
    assert_ne!(png, fs::read(picked["png"].as_str().unwrap()).unwrap());
    let direct = call(
        "render",
        json!({"width":96,"height":80,"samples":4,"sampleSeed":9}),
    );
    assert_eq!(png, fs::read(direct["png"].as_str().unwrap()).unwrap());
    let rebuilt = call("render", json!({"settingsFrom":2}));
    assert_eq!(
        png,
        fs::read(Path::new(rebuilt["manifest"].as_str().unwrap()).with_file_name("render.png"))
            .unwrap()
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn combined_reviews_keep_primary_pose_and_donor_authored_tracks() {
    let home = workspace();
    let call = |name, args| preview_call(&home, name, args);
    let scene: Value = serde_json::from_str(include_str!("../../examples/animation.json")).unwrap();
    call(
        "replace",
        json!({"base":1,"label":"Original","scene":scene}),
    );
    let primary = call(
        "render",
        json!({"width":80,"height":64,"time":1.25,"samples":2,"exposure":1.2}),
    );
    let donor = call(
        "render",
        json!({"width":64,"height":64,"time":3,"samples":1,"changes":{"exposure":-0.5}}),
    );
    let receipt = call(
        "replace",
        json!({"base":2,"label":"With donor exposure","scene":{"renderId":primary["renderId"],"take":{"renderId":donor["renderId"],"only":["/exposure","/animation"]}},"deliver":{"scale":2}}),
    );
    assert_eq!(receipt["renderSettings"]["width"], 160);
    assert_eq!(receipt["renderSettings"]["height"], 128);
    assert_eq!(receipt["renderSettings"]["time"], 1.25);
    let path = Path::new(receipt["manifest"].as_str().unwrap());
    let request: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(request["request"]["time"], 1.25);
    let final_scene = call("inspect", json!({}));
    assert_eq!(final_scene["scene"]["animation"], scene["animation"]);
    assert_eq!(final_scene["scene"]["exposure"], -0.5);
    let direct = call(
        "render",
        json!({"time":1.25,"width":160,"height":128,"samples":2}),
    );
    assert_eq!(
        fs::read(path.with_file_name("render.png")).unwrap(),
        fs::read(direct["png"].as_str().unwrap()).unwrap()
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn named_surface_contacts_respect_preview_and_revision() {
    let home = workspace();
    let call = |tool: &str, request: Value| -> Value {
        serde_json::from_str(&run(&home, &[tool, "-"], &request.to_string())).unwrap()
    };
    let mut scene: Value = serde_json::from_str(SCENE).unwrap();
    scene["parts"] = json!({
      "a":{"shape":"box","dimensions":[10,10,10],"position":[0,0,0],"material":"shell"},
      "b":{"shape":"box","dimensions":[10,10,10],"position":[9,1,2],"material":"shell"}
    });
    let saved = call(
        "replace",
        json!({"base":1,"label":"Pair","scene":scene,"select":[],
        "deliver":{"device":"cpu","width":64,"height":64,"samples":1}}),
    );
    let manifest: Value =
        serde_json::from_slice(&fs::read(saved["manifest"].as_str().unwrap()).unwrap()).unwrap();
    assert_eq!(manifest["request"]["backend"], "cpu");
    assert!(manifest["request"].get("device").is_none());
    let pair = json!({"first":"a","second":"b"});
    let mut trial = pair.clone();
    trial["changes"] = json!({"parts":{"b":{"position":[10,0,0]}}});
    assert_eq!(call("surface_contact", trial)["relation"], "coplanar");
    assert_eq!(
        call("surface_contact", pair.clone())["relation"],
        "crossing"
    );
    call(
        "edit",
        json!({"base":2,"label":"Gap","changes":{"parts":{"b":{"position":[12,0,0]}}}}),
    );
    assert_eq!(call("surface_contact", pair)["relation"], "separate");
    assert_eq!(
        call(
            "surface_contact",
            json!({"revision":2,"first":"a","second":"b"})
        )["relation"],
        "crossing"
    );
    fs::remove_dir_all(home).unwrap();
}

#[test]
fn contact_requirements_run_before_committing_or_rendering() {
    let home = workspace();
    let mut scene: Value = serde_json::from_str(SCENE).unwrap();
    scene["parts"] = json!({
      "a":{"shape":"box","dimensions":[10,10,10],"position":[0,0,0],"material":"shell"},
      "b":{"shape":"box","dimensions":[10,10,10],"position":[10,0,0],"material":"shell"}
    });
    let checks = json!([{"first":"a","second":"b","allow":["coplanar","touch"]}]);
    let changes = json!({"parts":{"b":{"position":[9,1,2]}}});
    let rejected = json!({"base":2,"label":"Crossing","changes":changes,"contacts":checks,
        "deliver":{"width":64,"height":64,"samples":1}});
    let mut invalid = rejected.clone();
    invalid["contacts"][0]["allow"] = json!(["crossing", "typo"]);
    let mut second = rejected.clone();
    second["contacts"] = json!([{"first":"a","second":"b","allow":["crossing"]},checks[0]]);
    let results = mcp_results(
        &home,
        &["mcp"],
        vec![
            mcp_call(
                "replace",
                json!({"base":1,"label":"Pair","scene":scene,"contacts":checks,"select":[]}),
            ),
            mcp_call("edit", rejected),
            mcp_call("edit", invalid),
            mcp_call("edit", second),
            mcp_call("inspect", json!({"select":[]})),
        ],
    );
    assert_eq!(
        mcp_payload(&results[0])["contacts"][0]["relation"],
        "coplanar"
    );
    for row in &results[1..4] {
        assert_eq!(row["isError"], true, "{row}");
    }
    let error = results[1]["content"][0]["text"].as_str().unwrap();
    assert!(
        error.contains("crossing") && error.contains("triangles"),
        "{error}"
    );
    assert!(results[3]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("contacts[1]"));
    assert_eq!(mcp_payload(&results[4])["revision"], 2);
    assert!(!home.join("renders").exists());
    let saved = mcp_results(
        &home,
        &["mcp"],
        vec![
            mcp_call(
                "edit",
                json!({"base":2,"label":"Allowed","changes":changes,
          "contacts":[{"first":"a","second":"b","allow":["crossing"]}],"select":[],
          "deliver":{"width":64,"height":64,"samples":1}}),
            ),
            mcp_call(
                "restore",
                json!({"base":3,"label":"Reset","revision":2,"contacts":checks,"select":[]}),
            ),
        ],
    );
    assert_eq!(
        mcp_payload(&saved[0])["contacts"][0]["relation"],
        "crossing"
    );
    assert_eq!(
        mcp_payload(&saved[1])["contacts"][0]["relation"],
        "coplanar"
    );
    fs::remove_dir_all(home).unwrap();
}
