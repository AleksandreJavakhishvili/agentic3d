//! Ground selected root parts together, preserving every local child transform.
mod footprint;
use super::{
    evaluate, extents, json, present, valid_name, Deserialize, Object, Scene, Shape, Value,
};
use std::collections::{BTreeMap, BTreeSet};

const DEFAULT_TOLERANCE: f64 = 0.001;
const EPSILON: f64 = 1e-9;

pub(crate) fn schema() -> Value {
    let id = json!({"type":"string","minLength":1});
    json!({
        "type":"object","additionalProperties":false,
        "oneOf":[{"required":["floor"]},{"required":["planeZ"]}],
        "properties":{
            "floor":id,
            "planeZ":{"type":"number","description":"Horizontal plane in world mm"},
            "tolerance":{"type":"number","minimum":0,"default":DEFAULT_TOLERANCE},
            "instances":{"type":"array","items":id,"minItems":1,"maxItems":2048,"description":"Movable prefab placements"},
            "loadXY":{"type":"array","items":{"type":"number"},"minItems":2,"maxItems":2,"description":"World load point in mm for support margin"},
            "minMargin":{"type":"number","minimum":0,"description":"Require this load margin in mm"},
            "parts":{"type":"array","items":id,"minItems":1,"maxItems":2048,
                "description":"Movable root parts, including all descendants. Omit both selections for all roots and instances except the floor."},
            "requireContacts":{"type":"array","items":id,"minItems":1,"maxItems":64,
                "description":"Selected objects that must each touch the plane after translation"}
        }
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Options {
    #[serde(default, deserialize_with = "present")]
    floor: Option<String>,
    #[serde(default, deserialize_with = "present")]
    plane_z: Option<f64>,
    #[serde(default, deserialize_with = "present")]
    parts: Option<Vec<String>>,
    #[serde(default, deserialize_with = "present")]
    instances: Option<Vec<String>>,
    #[serde(default, rename = "loadXY", deserialize_with = "present")]
    load_xy: Option<[f64; 2]>,
    #[serde(default, deserialize_with = "present")]
    min_margin: Option<f64>,
    #[serde(default, deserialize_with = "present")]
    require_contacts: Option<Vec<String>>,
    #[serde(default, deserialize_with = "present")]
    tolerance: Option<f64>,
}

fn state(gap: f64, tolerance: f64) -> &'static str {
    let band = tolerance + EPSILON;
    if gap > band {
        "floating"
    } else if gap < -band {
        "embedded"
    } else {
        "contact"
    }
}

struct Measurement {
    clearance: f64,
    summary: Value,
    contacts: BTreeMap<String, bool>,
    footprint: Option<Value>,
}

pub(crate) fn apply(source: &mut Value, options: &Value) -> Result<Value, String> {
    if source["generator"] != "assembly"
        || ["animation", "physics", "game"]
            .iter()
            .any(|k| source.get(k).is_some())
    {
        return Err("Grounding requires a static assembly".into());
    }
    let Object(options) = Object::<Options>::deserialize(options).map_err(|e| e.to_string())?;
    let tolerance = options.tolerance.unwrap_or(DEFAULT_TOLERANCE);
    if tolerance < 0.0 {
        return Err("Expected nonnegative grounding tolerance".into());
    }
    if options
        .min_margin
        .is_some_and(|m| m < 0. || options.load_xy.is_none())
    {
        return Err("minMargin requires loadXY and a nonnegative distance".into());
    }
    for (key, names, limit) in [
        ("instances", &options.instances, 2048),
        ("parts", &options.parts, 2048),
        ("requireContacts", &options.require_contacts, 64),
    ] {
        if let Some(names) = names {
            if !(1..=limit).contains(&names.len()) || names.iter().any(|n| !valid_name(n)) {
                return Err(format!("Expected 1–{limit} valid names for {key}"));
            }
        }
    }
    let Object(mut scene) = Object::<Scene>::deserialize(&*source).map_err(|e| e.to_string())?;

    let floor = options.floor.as_deref();
    let height = match (floor, options.plane_z) {
        (None, Some(z)) => z,
        (Some(name), None) => {
            let part = scene
                .parts
                .get(name)
                .filter(|p| p.shape == Shape::Box && p.parent.is_none() && p.rotation == [0.; 3])
                .ok_or("Floor must be an unrotated root box")?;
            part.position[2] + part.dimensions[2] / 2.
        }
        _ => return Err("Choose exactly one floor or planeZ".into()),
    };
    let all = options.parts.is_none() && options.instances.is_none();
    let copies: BTreeSet<_> = match options.instances {
        Some(names) => names.into_iter().collect(),
        None if all => scene.instances.keys().cloned().collect(),
        None => BTreeSet::new(),
    };
    for id in &copies {
        if !scene.instances.contains_key(id) {
            return Err(format!("Unknown instance {id}"));
        }
    }
    let roots: BTreeSet<String> = match options.parts {
        None if !all => BTreeSet::new(),
        Some(names) => names.into_iter().collect(),
        None => scene
            .parts
            .iter()
            .filter(|(name, p)| p.parent.is_none() && Some(name.as_str()) != floor)
            .map(|(name, _)| name.clone())
            .collect(),
    };
    for name in &roots {
        if Some(name.as_str()) == floor
            || !scene.parts.get(name).is_some_and(|p| p.parent.is_none())
        {
            return Err(format!("Expected a movable root part: {name}"));
        }
    }
    // Record placement ownership during expansion. Splitting IDs at underscores
    // cannot distinguish a placement prefix from a local part name.
    let mut selected = roots.clone();
    let expand = |scene: &mut Scene, selected: &mut BTreeSet<String>| -> Result<(), String> {
        if !scene.instances.is_empty() || !scene.prefabs.is_empty() {
            super::prefab::expand(scene, None, |id, root| {
                if copies.contains(id) {
                    selected.insert(root.to_owned());
                }
            })?;
        }
        scene.validate()
    };
    expand(&mut scene, &mut selected)?;
    let measure = |scene: &Scene| -> Result<Measurement, String> {
        // Evaluation checks missing parents and cycles before walking the hierarchy.
        let frame = evaluate(scene, Some(source))?;
        let mut gaps = Vec::new();
        let mut clearance = f64::INFINITY;
        let mut contacts = BTreeMap::new();
        let mut embedded = 0;
        for part in &frame.instances {
            let mut root = part.name.as_ref();
            while let Some(parent) = scene.parts[root].parent.as_deref() {
                root = parent;
            }
            if !selected.contains(root) {
                continue;
            }
            let (min, max, bottom) = extents(&frame, part);
            if !min.iter().chain(&max).all(|v| v.is_finite()) {
                return Err("Invalid assembly geometry".into());
            }
            if let Some(name) = floor {
                let base = &scene.parts[name];
                for axis in 0..2 {
                    let radius = base.dimensions[axis] / 2. + EPSILON;
                    if min[axis] < base.position[axis] - radius
                        || max[axis] > base.position[axis] + radius
                    {
                        return Err(format!(
                            "Assembly extends beyond floor box at {}",
                            part.name
                        ));
                    }
                }
            }
            let gap = min[2] - height;
            clearance = clearance.min(gap);
            let status = state(gap, tolerance);
            contacts.insert(part.name.to_string(), status == "contact");
            if status == "embedded" {
                embedded += 1;
            }
            gaps.push((part, gap, bottom));
        }
        if gaps.is_empty() {
            return Err("No objects selected for grounding".into());
        }
        let mut lowest = Vec::new();
        let mut lowest_count = 0;
        for (part, gap, bottom) in gaps {
            if state(gap - clearance, tolerance) == "contact" {
                lowest_count += 1;
                if lowest.len() < 16 {
                    lowest.push(json!({"name":part.name,"clearance":gap,"point":bottom}));
                }
            }
        }
        let footprint = if state(clearance, tolerance) == "contact" {
            options
                .load_xy
                .map(|load| footprint::measure(&frame, &contacts, height, tolerance, load))
                .transpose()?
        } else {
            None
        };
        Ok(Measurement {
            footprint,
            clearance,
            contacts,
            summary: json!({
                "clearance":clearance,"state":state(clearance,tolerance),"embedded":embedded,
                "lowestCount":lowest_count,"lowest":lowest
            }),
        })
    };

    let original = measure(&scene)?;
    let delta = if state(original.clearance, tolerance) == "contact" {
        0.
    } else {
        -original.clearance
    };
    let moved;
    let verified = if delta == 0. {
        &original
    } else {
        // Re-expand the actual edited placements so verification uses the same
        // transform composition and coordinate limits as reopening the project.
        if !copies.is_empty() {
            let Object(mut candidate) =
                Object::<Scene>::deserialize(&*source).map_err(|e| e.to_string())?;
            for name in &copies {
                candidate.instances.get_mut(name).unwrap().position[2] += delta;
            }
            for name in &roots {
                candidate.parts.get_mut(name).unwrap().position[2] += delta;
            }
            expand(&mut candidate, &mut BTreeSet::new())?;
            scene = candidate;
        } else {
            for name in &roots {
                scene.parts.get_mut(name).unwrap().position[2] += delta;
            }
            scene.validate()?;
        }
        moved = measure(&scene)?;
        &moved
    };
    if state(verified.clearance, tolerance) != "contact" {
        return Err("Could not verify assembly placement".into());
    }
    let mut report = json!({"planeZ":height,"tolerance":tolerance,"objects":original.contacts.len(),
        "deltaZ":delta,"before":original.summary,"verified":verified.summary});
    if let Some(required) = options.require_contacts {
        for name in &required {
            match verified.contacts.get(name) {
                None => {
                    return Err(format!(
                        "Required contact outside grounding selection: {name}"
                    ))
                }
                Some(false) => return Err(format!("Required contact still floating: {name}")),
                Some(true) => (),
            }
        }
        report["verifiedContacts"] = json!(required);
    }
    if let Some(footprint) = &verified.footprint {
        if let Some(min) = options.min_margin {
            let margin = footprint["marginMm"]
                .as_f64()
                .ok_or("Required load margin needs a nondegenerate support polygon")?;
            if margin + EPSILON < min {
                return Err(format!("Load margin {margin} mm below required {min} mm"));
            }
        }
        report["footprint"] = footprint.clone();
    }
    if delta != 0. {
        for id in copies {
            let z = &mut source["instances"][id]["position"][2];
            *z = json!(z.as_f64().unwrap() + delta);
        }
        for name in roots {
            source["parts"][&name]["position"][2] = json!(scene.parts[&name].position[2]);
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::super::tests::scene;
    use super::*;

    fn stage() -> Value {
        let mut s = scene();
        s["parts"] = json!({
            "floor":{"shape":"box","material":"clay","dimensions":[20,20,4],"position":[0,0,-2]},
            "hinge":{"shape":"box","material":"clay","dimensions":[2,2,2],"position":[0,0,4],"rotation":[0,90,0]},
            "pad":{"shape":"box","material":"clay","dimensions":[2,2,2],"position":[5,0,0],"parent":"hinge"},
            "handle":{"shape":"box","material":"clay","dimensions":[2,2,2],"position":[4,0,10]}
        });
        s
    }

    #[test]
    fn moves_roots_together_and_verifies_rotated_descendant() {
        let mut s = stage();
        let original = s.clone();
        let options = json!({"floor":"floor","requireContacts":["pad"]});
        let report = apply(&mut s, &options).unwrap();
        assert_eq!(report["objects"], 3);
        assert_eq!(report["before"]["state"], "embedded");
        assert_eq!(report["before"]["embedded"], 1);
        assert_eq!(report["deltaZ"], 2.);
        assert_eq!(report["verified"]["state"], "contact");
        assert_eq!(report["verified"]["lowest"][0]["name"], "pad");
        assert_eq!(report["verifiedContacts"], json!(["pad"]));
        assert_eq!(s["parts"]["hinge"]["position"][2], 6.);
        assert_eq!(s["parts"]["handle"]["position"][2], 12.);
        for name in ["floor", "pad"] {
            assert_eq!(s["parts"][name], original["parts"][name]);
        }
        let placed = s.clone();
        assert_eq!(apply(&mut s, &options).unwrap()["deltaZ"], 0.);
        assert_eq!(s, placed);
    }

    #[test]
    fn explicit_selection_and_tolerance() {
        let mut s = stage();
        let original = s.clone();
        let report = apply(
            &mut s,
            &json!({"planeZ":8.5,"parts":["handle"],"tolerance":0.5}),
        )
        .unwrap();
        assert_eq!(report["before"], report["verified"]);
        assert_eq!(s, original);
        let report = apply(&mut s, &json!({"planeZ":1,"parts":["handle","handle"]})).unwrap();
        assert_eq!(report["objects"], 1);
        assert_eq!(report["deltaZ"], -8.);
        assert_eq!(report["verified"]["lowest"][0]["point"][2], 1.);
        assert_eq!(s["parts"]["hinge"], original["parts"]["hinge"]);
    }

    #[test]
    fn unused_vertices_do_not_support_the_mesh() {
        let mut s = scene();
        s["assets"] = json!({"tri":{"positions":[0,0,1,1,0,1,0,1,1,0,0,-1],"indices":[0,1,2]}});
        s["parts"]["base"]["shape"] = json!("mesh");
        s["parts"]["base"]["asset"] = json!("tri");
        let report = apply(&mut s, &json!({"planeZ":0})).unwrap();
        assert_eq!(report["deltaZ"], -5.);
        assert_eq!(
            report["verified"]["lowest"][0]["point"],
            json!([-3., -1., 0.])
        );
    }

    #[test]
    fn required_contacts_include_objects_beyond_the_preview() {
        let mut s = scene();
        for i in 1..=16 {
            s["parts"][format!("copy{i}")] = s["parts"]["base"].clone();
        }
        let report = apply(&mut s, &json!({"planeZ":0,"requireContacts":["copy16"]})).unwrap();
        assert_eq!(report["verified"]["lowestCount"], 17);
        assert_eq!(report["verified"]["lowest"].as_array().unwrap().len(), 16);
        assert_eq!(report["verifiedContacts"], json!(["copy16"]));
    }

    #[test]
    fn failures_do_not_publish_edits() {
        let mut s = stage();
        let original = s.clone();
        for options in [
            json!({}),
            json!({"floor":"floor","planeZ":0}),
            json!({"floor":"hinge"}),
            json!({"floor":"floor","parts":["floor"]}),
            json!({"floor":"floor","parts":["pad"]}),
            json!({"planeZ":0,"parts":["missing"]}),
            json!({"planeZ":0,"parts":[]}),
            json!({"planeZ":0,"parts":null}),
            json!({"planeZ":null}),
            json!({"planeZ":0,"tolerance":-1}),
            json!({"planeZ":0,"instances":["a"]}),
            json!({"planeZ":0,"loadXY":[0]}),
            json!({"planeZ":0,"minMargin":1}),
            json!({"planeZ":0,"loadXY":[0,0],"minMargin":-1}),
            json!({"planeZ":0,"loadXY":[500,500],"minMargin":0}),
            json!({"floor":"floor","requireContacts":["handle"]}),
            json!({"planeZ":0,"parts":["handle"],"requireContacts":["pad"]}),
            json!({"planeZ":0,"requireContacts":vec!["pad";65]}),
            json!({"planeZ":0,"parts":vec!["handle";2049]}),
            json!({"planeZ":10001}),
        ] {
            assert!(apply(&mut s, &options).is_err(), "{options}");
            assert_eq!(s, original);
        }
        s["parts"]["pad"]["position"][1] = json!(10);
        assert!(apply(&mut s, &json!({"floor":"floor"}))
            .unwrap_err()
            .contains("beyond floor"));
    }

    #[test]
    fn rejects_unsupported_projects_and_cycles() {
        for (key, value) in [
            ("generator", json!("torus")),
            ("animation", json!({})),
            ("physics", json!({})),
            ("game", json!({})),
            ("prefabs", json!({"a":{"parts":{}}})),
            ("instances", json!({"i":{"prefab":"a","position":[0,0,0]}})),
        ] {
            let mut s = scene();
            s[key] = value;
            assert!(apply(&mut s, &json!({"planeZ":0})).is_err());
        }
        let mut s = stage();
        s["parts"]["hinge"]["parent"] = json!("pad");
        assert!(apply(&mut s, &json!({"planeZ":0})).is_err());
    }
}
