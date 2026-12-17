//! Promote an intact static preview without tracing the reviewed pixels again.
use super::{evaluate, parse, publish, settings};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, time::Instant};

fn checksum(shot: &Value, png: &[u8]) -> String {
    let mut hash = Sha256::new();
    serde_json::to_writer(&mut hash, shot).expect("JSON value");
    hash.update(png);
    format!("{:x}", hash.finalize())
}

pub(super) fn seal(shot: &mut Value, png: &[u8], args: &Value) {
    // Sampled snapshots may have lost authoring tracks or game state.
    if shot["scene"].get("animation").is_none()
        && ["freeze", "time", "replay"]
            .iter()
            .all(|k| args.get(k).is_none())
    {
        shot["previewHash"] = json!(checksum(shot, png));
    }
}

fn read_file(path: &Path, max: u64) -> Result<Vec<u8>, String> {
    let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > max {
        return Err("Invalid preview file".into());
    }
    fs::read(path).map_err(|e| e.to_string())
}

pub(crate) struct Preview {
    pub scene: Value,
    shot: Value,
    png: Vec<u8>,
}
impl Preview {
    pub fn load(base: i64, reference: &Value) -> Result<Self, String> {
        let id = reference["renderId"].as_str().ok_or("Expected render ID")?;
        let suffix = id
            .strip_prefix(&format!("r{base}-"))
            .ok_or("Preview must belong to base revision")?;
        if reference.as_object().unwrap().len() != 1
            || suffix.split('-').count() != 3
            || !suffix
                .split('-')
                .all(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
        {
            return Err("Expected a single preview render ID".into());
        }
        let dir = crate::home()
            .map_err(|e| e.to_string())?
            .join("renders")
            .join(id);
        if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            return Err("Missing preview".into());
        }
        let mut shot: Value = serde_json::from_slice(&read_file(
            &dir.join("shot.json"),
            (crate::MAX_SOURCE as u64) * 2,
        )?)
        .map_err(|e| e.to_string())?;
        if shot["id"] != id || shot["revision"] != base {
            return Err("Invalid preview metadata".into());
        }
        let hash = shot
            .as_object_mut()
            .unwrap()
            .shift_remove("previewHash")
            .ok_or("Expected a static preview with a checksum")?;
        let png = read_file(&dir.join("render.png"), 96 << 20)?;
        if hash != checksum(&shot, &png) {
            return Err("Preview checksum mismatch".into());
        }
        Ok(Self {
            scene: shot["scene"].take(),
            shot,
            png,
        })
    }

    pub fn deliver(self, revision: i64, scene: Value, source: &str) -> Result<Value, String> {
        let start = Instant::now();
        let parsed = parse(source)?;
        let frame = evaluate(&parsed, Some(&scene))?;
        let super::super::glb::Export {
            bytes,
            instances,
            meshes,
            ..
        } = super::super::glb::export_frame(&parsed, &frame, None, None)?;
        let (_, mut receipt) = settings(&self.shot)?;
        let manifest = json!({"version":1,"revision":revision,"request":receipt,"instances":instances,"meshes":meshes,"reusedRenderId":self.shot["id"]});
        for key in ["metrics", "sampling", "metering", "ground"] {
            if let Some(value) = self.shot.get(key) {
                receipt[key] = value.clone()
            }
        }
        receipt["reusedRenderId"] = self.shot["id"].clone();
        receipt["revision"] = json!(revision);
        receipt["elapsedMs"] = json!(start.elapsed().as_secs_f64() * 1000.);
        let delivery = (source.as_bytes().to_vec(), bytes, manifest);
        let (mut result, _) = publish(
            revision,
            scene,
            receipt,
            self.png,
            Some(delivery),
            &json!({"bundle":true}),
            true,
        )?;
        result["reusedRenderId"] = self.shot["id"].clone();
        Ok(result)
    }
}
