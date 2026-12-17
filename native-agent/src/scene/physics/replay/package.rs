use super::{advance, duration, load, overlay::browser_frame, Axes, Object, Session};
use crate::scene::viewport::{View, HEIGHT, WIDTH};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufWriter, Write},
    path::Path,
};

pub(super) fn capture(path: &std::path::Path, pixels: &[u32]) -> Result<(), String> {
    let out = fs::File::create_new(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let mut encoder = png::Encoder::new(BufWriter::new(out), WIDTH as u32, HEIGHT as u32);
    encoder.set_color(png::ColorType::Rgb);
    let mut w = encoder.write_header().map_err(|e| e.to_string())?;
    let rgb: Vec<_> = pixels
        .iter()
        .flat_map(|v| [(v >> 16) as u8, (v >> 8) as u8, *v as u8])
        .collect();
    w.write_image_data(&rgb).map_err(|e| e.to_string())?;
    w.finish().map_err(|e| e.to_string())
}

pub(super) struct Package {
    pub(super) html: String,
    source: String,
    pixels: Vec<u32>,
    outcome: Value,
}

pub(super) fn build(
    source: Value,
    player: &Path,
    winning: Option<&Value>,
) -> Result<Package, String> {
    let data = source.to_string();
    if data.len() > crate::MAX_SOURCE {
        return Err("Game exceeds 32 MB".into());
    }
    let (scene, game) = load(source)?;
    let inputs: Vec<Object<Axes>> = match winning {
        Some(value) => serde_json::from_value(value.clone()).map_err(|e| e.to_string())?,
        None => Vec::new(),
    };
    let steps = if winning.is_some() {
        duration(&inputs)?
    } else {
        1
    };
    if !(1..=10000).contains(&steps) {
        return Err("Expected 1..10000 ticks".into());
    }
    let mut session = Session::new(&scene, &game, steps)?;
    if winning.is_some() {
        advance(&mut session, &inputs, steps)?;
        if session.status != "won" {
            return Err(format!(
                "Expected win, got {} at tick {} with score {}",
                session.status, session.tick, session.state.score
            ));
        }
    }
    let mut view = View::new(&scene)?;
    browser_frame(&mut view, &session, false)?;
    // The host selects the executable. Never take player paths from tool arguments.
    let wasm = fs::read(player).map_err(|e| format!("Cannot read WebAssembly player: {e}"))?;
    if !wasm.starts_with(b"\0asm\x01\0\0\0") {
        return Err("Expected WebAssembly player".into());
    }
    let html = include_str!("../../../player.html")
        .replace("@WEBGPU@", include_str!("../../../webgpu.js"))
        .replace("@PLAYER@", &STANDARD.encode(wasm))
        .replace("@SCENE@", &STANDARD.encode(&data));
    let outcome = json!({"status":session.status,"ticks":session.tick,"score":session.state.score});
    Ok(Package {
        html,
        source: data,
        pixels: view.pixels,
        outcome,
    })
}

pub(super) fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = fs::File::create_new(path).map_err(|e| e.to_string())?;
    if let Err(e) = file.write_all(bytes) {
        drop(file);
        let _ = fs::remove_file(path);
        return Err(e.to_string());
    }
    Ok(())
}

pub(crate) fn export(
    source: Value,
    args: &Value,
    finish: impl FnOnce(&mut Value, Option<&Value>) -> Result<(), String>,
) -> Result<Value, String> {
    if args.get("inline").is_some_and(|v| !v.is_boolean()) {
        return Err("Expected boolean inline".into());
    }
    let player =
        std::env::var_os("AGENTIC3D_WEB_PLAYER").ok_or("Configure AGENTIC3D_WEB_PLAYER")?;
    let mut winning = args.get("winningInputs");
    let search;
    if let Some(mode) = args["retime"].as_str() {
        search = super::timing::nearest(
            source.clone(),
            winning.ok_or("retime requires winningInputs")?,
            mode,
        )?;
        winning = Some(&search["replay"]["inputs"]);
    } else if let Some(options) = args.get("retime") {
        let mut query = options.clone();
        for key in query.as_object().ok_or("Expected retime options")?.keys() {
            if !matches!(
                key.as_str(),
                "from" | "through" | "hold" | "press" | "substeps" | "backends" | "payloads"
            ) {
                return Err(format!("Unknown retime option {key}"));
            }
        }
        query["inputs"] = winning.ok_or("retime requires winningInputs")?.clone();
        search = super::timing::search(source.clone(), &query)?;
        winning = Some(search["replay"].get("inputs").ok_or_else(|| {
            format!(
                "No winning timing among {} candidates. Conflicts: {}",
                search["tested"], search["conflicts"]
            )
        })?);
    } else {
        search = Value::Null;
    }
    // Replay the chosen controls independently on the unmodified export scene.
    let package = build(source, Path::new(&player), winning)?;
    let dir = crate::output_dir("exports", "game").map_err(|e| e.to_string())?;
    let asset = dir.join("game.html");
    let preview = dir.join("preview.png");
    let bytes = package.html.as_bytes();
    let mut receipt = json!({"asset":asset,"png":preview,"bytes":bytes.len(),"sha256":format!("{:x}",Sha256::digest(bytes)),"frame":package.outcome});
    if let Some(timing) = search.get("timing") {
        receipt["timing"] = timing.clone();
    } else if !search.is_null() {
        receipt["timing"] = json!({"selected":search["selected"],"tested":search["tested"],"shared":search["shared"]});
    }
    // Write to our unique directory before taking a revision lock. A failed
    // conditional save must discard the entire candidate, including sidecars.
    let publish = || {
        write(&asset, bytes)?;
        capture(&preview, &package.pixels)?;
        if let Some(inputs) = winning {
            let project = dir.join("scene.json");
            let replay = dir.join("replay.json");
            write(&project, package.source.as_bytes())?;
            write(&replay, json!({"inputs":inputs}).to_string().as_bytes())?;
            receipt["project"] = json!(project);
            receipt["replay"] = json!(replay);
        }
        finish(&mut receipt, winning)
    };
    if let Err(e) = publish() {
        let _ = fs::remove_dir_all(&dir);
        return Err(e);
    }
    Ok(receipt)
}
