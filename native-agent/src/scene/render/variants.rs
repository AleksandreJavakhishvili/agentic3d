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
    for key in [
        "meters",
        "autoExposure",
        "time",
        "freeze",
        "replay",
        "product",
    ] {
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
                    if base[group].get(name).is_none() || !fields.is_object() {
                        return Err(format!("Invalid variants[{index}].{group}.{name}"));
                    }
                }
            }
            crate::project::patch(base.clone(), patch)
                .map_err(|e| format!("variants[{index}]: {e}"))
        })
        .collect()
}
