use super::super::{meter_mask, Frame, Scene};
use crate::display::meter::Meter;
use serde_json::{json, Value};

pub(super) fn schema() -> Value {
    let fraction = json!({"type":"number","minimum":0,"maximum":1});
    let extent = json!({"type":"number","exclusiveMinimum":0,"maximum":1});
    json!({"oneOf":[{"type":"boolean"},{"type":"object","additionalProperties":false,"properties":{
        "objects":{"oneOf":[{"const":"auto"},{"type":"array","minItems":1,"maxItems":4096,"items":{"type":"string","minLength":1}}]},
        "region":{"type":"object","required":["x","y","width","height"],"additionalProperties":false,
            "properties":{"x":fraction,"y":fraction,"width":extent,"height":extent}},
        "targetLuma":{"type":"number","minimum":0,"maximum":255,"default":145},
        "minContrast":{"type":"number","minimum":0,"maximum":127.5,"default":45},
        "maxClipping":{"type":"number","minimum":0,"maximum":1,"default":0.02}
    }}]})
}

fn crop(region: Option<&Value>, width: usize, height: usize) -> Result<[usize; 4], String> {
    let Some(r) = region else {
        return Ok([0, 0, width, height]);
    };
    let field = |key: &str| r[key].as_f64().ok_or("Invalid metering region");
    let (x, y, w, h) = (field("x")?, field("y")?, field("width")?, field("height")?);
    if r.as_object().is_none_or(|v| v.len() != 4)
        || x < 0.
        || y < 0.
        || w <= 0.
        || h <= 0.
        || x + w > 1.
        || y + h > 1.
    {
        return Err("Metering region must fit inside the image".into());
    }
    let edge = |v: f64, size: usize| (v * size as f64 - 0.5).ceil() as usize;
    Ok([
        edge(x, width),
        edge(y, height),
        edge(x + w, width),
        edge(y + h, height),
    ])
}

pub(super) fn prepare(
    scene: &Scene,
    frame: &Frame<'_>,
    width: usize,
    height: usize,
    args: &Value,
) -> Result<Vec<Option<Meter>>, String> {
    let Some(inputs) = args.get("meters") else {
        return Ok(vec![single(scene, frame, width, height, args, None)?]);
    };
    if args.get("autoExposure").is_some()
        || args.get("exposure").is_some()
        || args["bundle"] == true
        || args["inline"] == true
    {
        return Err("Use meters without autoExposure, exposure, bundle or inline images".into());
    }
    let inputs = inputs
        .as_array()
        .filter(|v| (1..=8).contains(&v.len()))
        .ok_or("Expected 1–8 exposure meters")?;
    // Bound retained masks and encoded PNGs together to one maximum-size frame.
    if inputs.len() * width * height > 4096 * 4096 {
        return Err(
            "Reduce study dimensions or meter count to at most 16777216 total pixels".into(),
        );
    }
    inputs
        .iter()
        .enumerate()
        .map(|(index, input)| {
            if !input.is_object() {
                return Err(format!("Expected meters[{index}] object"));
            }
            single(
                scene,
                frame,
                width,
                height,
                &json!({"autoExposure":input}),
                None,
            )
            .map_err(|error| format!("meters[{index}] {error}"))
        })
        .collect()
}

pub(super) fn single(
    scene: &Scene,
    frame: &Frame<'_>,
    width: usize,
    height: usize,
    args: &Value,
    pinned: Option<&Meter>,
) -> Result<Option<Meter>, String> {
    let Some(input) = args.get("autoExposure") else {
        return Ok(None);
    };
    if input == false {
        return Ok(None);
    }
    if args.get("exposure").is_some() {
        return Err("Use either exposure or autoExposure".into());
    }
    let schema = schema();
    let fields = &schema["oneOf"][1]["properties"];
    if input != true
        && input
            .as_object()
            .is_none_or(|o| o.keys().any(|key| fields.get(key).is_none()))
    {
        return Err("Expected autoExposure boolean or metering options".into());
    }
    let number = |key: &str| {
        let field = &fields[key];
        input
            .get(key)
            .unwrap_or(&field["default"])
            .as_f64()
            .filter(|v| {
                *v >= field["minimum"].as_f64().unwrap() && *v <= field["maximum"].as_f64().unwrap()
            })
            .ok_or_else(|| format!("Invalid autoExposure.{key}"))
    };
    let target = number("targetLuma")?;
    let contrast = number("minContrast")?;
    let clipping = number("maxClipping")?;
    let auto = input["objects"] == "auto";
    let names = match input.get("objects") {
        None => None,
        Some(_) if auto => None,
        Some(v) => Some(
            serde_json::from_value::<Vec<String>>(v.clone())
                .ok()
                .filter(|names| {
                    (1..=4096).contains(&names.len()) && names.iter().all(|n| !n.is_empty())
                })
                .ok_or("Expected meter objects to be auto or 1–4096 object names")?,
        ),
    };
    // A backdrop picked at preview size must stay excluded at verification size.
    let names = match pinned {
        Some(previous) if auto => previous.excluded.as_ref().map(|id| {
            frame
                .instances
                .iter()
                .filter(|part| part.name.as_ref() != id.as_str())
                .map(|part| part.name.to_string())
                .collect()
        }),
        _ => names,
    };
    let crop = crop(input.get("region"), width, height)?;
    let (mask, excluded) = meter_mask::mask(
        scene,
        frame,
        width,
        height,
        crop,
        names.as_deref(),
        auto && pinned.is_none(),
    )?;
    Ok(Some(Meter {
        fixed: pinned.is_some(),
        ranked: args.get("lighting").is_some(),
        mask,
        excluded: pinned.and_then(|m| m.excluded.clone()).or(excluded),
        target,
        contrast,
        clipping,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn half_open_crop_uses_pixel_centers() {
        assert_eq!(
            crop(
                Some(&json!({"x":0.125,"y":0.5,"width":0.5,"height":0.5})),
                4,
                6
            )
            .unwrap(),
            [0, 3, 2, 6]
        );
        assert!(crop(Some(&json!({"x":0.6,"y":0,"width":0.5,"height":1})), 4, 6).is_err());
    }
}
