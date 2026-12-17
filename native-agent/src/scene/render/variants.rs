use super::Settings;
use serde_json::{json, Value};

// Keep only the varying records. Geometry, camera and assets belong to the base frame.
pub(super) fn prepare(
    source: &Value,
    args: &Value,
    options: &Settings,
) -> Result<Vec<Value>, String> {
    let Some(list) = args.get("variants") else {
        return Ok(Vec::new());
    };
    let list = list
        .as_array()
        .filter(|v| (2..=8).contains(&v.len()))
        .ok_or("Expected 2 to 8 variants")?;
    if options.width as usize * options.height as usize * list.len() > 4_194_304 {
        return Err("Variants exceed 4194304 total pixels".into());
    }
    let generated = args.get("lighting").is_some();
    if !generated && args.get("autoExposure").is_some() {
        return Err("Cannot combine variants with autoExposure".into());
    }
    for key in ["meters", "product"] {
        if args.get(key).is_some() {
            return Err(format!("Cannot combine variants with {key}"));
        }
    }
    if args["bundle"] == true {
        return Err("Cannot bundle variants".into());
    }
    let base = json!({"materials":source["materials"],"lights":source["lights"]});
    list.iter()
        .enumerate()
        .map(|(index, patch)| {
            for (group, entries) in patch.as_object().ok_or("Expected variant object")? {
                if !matches!(group.as_str(), "materials" | "lights") {
                    return Err(format!("Unsupported variants[{index}] field {group}"));
                }
                for (name, fields) in entries.as_object().ok_or("Expected named patches")? {
                    if (!generated && base[group].get(name).is_none()) || !fields.is_object() {
                        return Err(format!("Invalid variants[{index}].{group}.{name}"));
                    }
                }
            }
            crate::project::patch(base.clone(), patch)
                .map_err(|e| format!("variants[{index}]: {e}"))
        })
        .collect()
}

// Reject a patch that the timeline would overwrite when the picked project reopens.
pub(crate) fn check_tracks(scene: &Value, args: &Value) -> Result<(), String> {
    let (Some(passes), Some(tracks)) = (
        args["variants"].as_array(),
        scene["animation"]["tracks"].as_array(),
    ) else {
        return Ok(());
    };
    for track in tracks {
        let Some(target) = track["target"].as_str() else {
            continue;
        };
        let Some((light, field)) = target
            .strip_prefix("lights.")
            .and_then(|v| v.split_once('.'))
        else {
            continue;
        };
        if passes
            .iter()
            .any(|pass| pass["lights"][light].get(field).is_some())
        {
            return Err(format!("Variant conflicts with animated {target}"));
        }
    }
    Ok(())
}
