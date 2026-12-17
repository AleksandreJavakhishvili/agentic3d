//! Promote a verified preview without tracing the reviewed pixels again.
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

pub(super) fn seal(shot: &mut Value, png: &[u8]) {
    shot["previewHash"] = json!(checksum(shot, png));
}

const POSE: [&str; 3] = ["time", "freeze", "replay"];

// Store the recipe against the immutable revision instead of duplicating assets in every tile.
pub(super) fn remember(receipt: &mut Value, source: &Value, args: &Value, index: usize) {
    if source.get("animation").is_none() && POSE.iter().all(|k| args.get(k).is_none()) {
        return;
    }
    let mut recipe = json!({});
    for key in POSE.into_iter().chain(["changes", "ground"]) {
        if let Some(v) = args.get(key) {
            recipe[key] = v.clone()
        }
    }
    if let Some(pass) = args["variants"].get(index) {
        recipe["variant"] = pass.clone()
    }
    if args.get("exposure").is_some() || receipt.get("metering").is_some() {
        recipe["exposure"] = source["exposure"].clone();
    }
    receipt["previewRecipe"] = recipe;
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
    pub recipe: Option<Value>,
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
            (crate::MAX_SOURCE as u64) * 4,
        )?)
        .map_err(|e| e.to_string())?;
        if shot["id"] != id || shot["revision"] != base {
            return Err("Invalid preview metadata".into());
        }
        let hash = shot
            .as_object_mut()
            .unwrap()
            .shift_remove("previewHash")
            .ok_or("Expected a preview with a checksum")?;
        let png = read_file(&dir.join("render.png"), 96 << 20)?;
        if hash != checksum(&shot, &png) {
            return Err("Preview checksum mismatch".into());
        }
        Ok(Self {
            scene: shot["scene"].take(),
            recipe: shot.as_object_mut().unwrap().shift_remove("previewRecipe"),
            shot,
            png,
        })
    }

    // Inherit only validated render settings from the sealed shot. The caller
    // resolves the selected scene and pose separately, as for any other pick.
    pub fn scaled_delivery(&self, options: &Value) -> Result<Value, String> {
        let scale = options["scale"]
            .as_u64()
            .filter(|n| (1..=64).contains(n))
            .ok_or("Expected integer scale 1..64")?;
        let (size, mut request) = settings(&self.shot)?;
        request["width"] = json!(u64::from(size.width) * scale);
        request["height"] = json!(u64::from(size.height) * scale);
        for (key, value) in options.as_object().unwrap() {
            match key.as_str() {
                "scale" => (),
                "width" | "height" | "settingsFrom" | "preview" => {
                    return Err(format!("Cannot combine scale and {key}"))
                }
                _ => request[key] = value.clone(),
            }
        }
        super::delivery_options(&request)
    }

    pub fn inherit_pose(&self, options: &mut Value) {
        if let Some(recipe) = &self.recipe {
            if POSE.iter().any(|key| options.get(key).is_some()) {
                return;
            }
            for key in POSE.into_iter().chain(["exposure"]) {
                if let Some(v) = recipe.get(key) {
                    options[key] = v.clone()
                }
            }
        }
    }

    pub fn deliver(
        mut self,
        revision: i64,
        scene: Value,
        source: &str,
        options: Option<&Value>,
    ) -> Result<Value, String> {
        let start = Instant::now();
        let scene = if self.recipe.is_some() {
            self.scene.take()
        } else {
            scene
        };
        let parsed = parse(&scene.to_string())?;
        let frame = evaluate(&parsed, Some(&scene))?;
        let super::super::glb::Export {
            bytes,
            instances,
            meshes,
            product,
        } = super::super::glb::export_frame(&parsed, &frame, None, options)?;
        let (_, mut receipt) = settings(&self.shot)?;
        let mut request = receipt.clone();
        self.inherit_pose(&mut request);
        if let Some(options) = options {
            request["product"] = options.clone();
            request["bundle"] = json!(true);
        }
        let mut manifest = json!({"version":1,"revision":revision,"request":request,"instances":instances,"meshes":meshes,"reusedRenderId":self.shot["id"]});
        if let Some(product) = product {
            manifest["product"] = product;
        }
        for key in ["metrics", "sampling", "metering", "ground", "replay"] {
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
