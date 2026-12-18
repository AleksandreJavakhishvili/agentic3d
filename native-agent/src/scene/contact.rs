//! Surface evidence only. Fully enclosed meshes can have disjoint boundaries.
use super::{evaluate, parse, Frame, Vector};
use agentic3d_geometry::contact::{classify, Contact};
use serde_json::{json, Value};
use std::collections::BTreeSet;

struct Face {
    points: [Vector; 3],
    low: Vector,
    high: Vector,
}

// Pad only the broad phase for floating point rotation and translation noise.
const PAD: f64 = 1e-8;

fn faces(frame: &Frame<'_>, name: &str) -> Result<Vec<Face>, String> {
    let part = frame
        .instances
        .iter()
        .find(|p| p.name == name)
        .ok_or_else(|| format!("Unknown object {name}"))?;
    let mesh = &frame.meshes[&part.mesh];
    let vertices: Vec<_> = mesh
        .positions
        .iter()
        .map(|&v| part.pose.position(v, part.dimensions))
        .collect();
    Ok(mesh
        .indices
        .chunks_exact(3)
        .map(|tri| {
            let points = std::array::from_fn(|k| vertices[tri[k] as usize]);
            Face {
                low: std::array::from_fn(|k| {
                    points.iter().map(|p| p[k]).fold(f64::INFINITY, f64::min) - PAD
                }),
                high: std::array::from_fn(|k| {
                    points
                        .iter()
                        .map(|p| p[k])
                        .fold(f64::NEG_INFINITY, f64::max)
                        + PAD
                }),
                points,
            }
        })
        .collect())
}

fn strongest(
    parts: &[Vec<Face>; 2],
    work: &mut usize,
) -> Result<(Contact, Option<[usize; 2]>), String> {
    // Sweep closed X intervals. At a tie start events precede end events.
    let mut events = Vec::new();
    for (side, faces) in parts.iter().enumerate() {
        for (i, f) in faces.iter().enumerate() {
            events.push((f.low[0], false, side, i));
            events.push((f.high[0], true, side, i));
        }
    }
    events.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap());
    let mut active = [BTreeSet::<usize>::new(), BTreeSet::new()];
    let mut best = (Contact::Separate, None);

    for (_, end, side, i) in events {
        if end {
            active[side].remove(&i);
            continue;
        }
        for &j in &active[1 - side] {
            *work += 1;
            if *work > 20_000_000 {
                return Err("Surface query too dense, simplify the selected meshes".into());
            }
            let ids = if side == 0 { [i, j] } else { [j, i] };
            let a = &parts[0][ids[0]];
            let b = &parts[1][ids[1]];
            if (1..3).any(|k| a.high[k] < b.low[k] || b.high[k] < a.low[k]) {
                continue;
            }
            let kind = classify(a.points, b.points);
            if kind > best.0 {
                best = (kind, Some(ids));
                if kind == Contact::Crossing {
                    break;
                }
            }
        }
        if best.0 == Contact::Crossing {
            break;
        }
        active[side].insert(i);
    }
    Ok(best)
}

pub(crate) fn report(source: &Value, args: &Value) -> Result<Value, String> {
    let scene = parse(&source.to_string())?;
    let frame = evaluate(&scene, Some(source))?;
    pair(&frame, args, &mut 0)
}

fn pair(frame: &Frame<'_>, args: &Value, work: &mut usize) -> Result<Value, String> {
    let first = args["first"].as_str().ok_or("Expected first object name")?;
    let second = args["second"]
        .as_str()
        .ok_or("Expected second object name")?;
    if first == second {
        return Err("Select two distinct objects".into());
    }
    let (kind, witness) = strongest(&[faces(frame, first)?, faces(frame, second)?], work)?;
    let relation = match kind {
        Contact::Separate => "separate",
        Contact::Touch => "touch",
        Contact::Coplanar => "coplanar",
        Contact::Crossing => "crossing",
    };
    Ok(json!({"first":first,"second":second,"relation":relation,"triangles":witness}))
}

const MAX_CHECKS: usize = 16;
const RELATIONS: [&str; 4] = ["separate", "touch", "coplanar", "crossing"];

pub(crate) fn schema() -> Value {
    let name = json!({"type":"string","minLength":1});
    json!({
        "type":"array","minItems":1,"maxItems":MAX_CHECKS,
        "description":"Check rest-pose surface pairs before saving or rendering. No containment test.",
        "items":{"type":"object","additionalProperties":false,
            "required":["first","second","allow"],"properties":{
                "first":name,"second":name,
                "allow":{"type":"array","minItems":1,"maxItems":4,"uniqueItems":true,
                    "items":{"enum":RELATIONS}}
            }}
    })
}

// Evaluate the candidate once in place of the ordinary counts validation.
// Share the sweep budget across all pairs so batching cannot multiply it.
pub(crate) fn verify(source: &str, checks: &Value) -> Result<Value, String> {
    let checks = checks
        .as_array()
        .filter(|a| (1..=MAX_CHECKS).contains(&a.len()))
        .ok_or("Expected 1 to 16 contacts")?;
    let scene = parse(source)?;
    let frame = evaluate(&scene, None)?;
    let mut work = 0;
    let mut reports = Vec::new();
    for (i, check) in checks.iter().enumerate() {
        let allow = check["allow"]
            .as_array()
            .filter(|a| (1..=RELATIONS.len()).contains(&a.len()))
            .ok_or_else(|| format!("contacts[{i}]: expected allow list"))?;
        if check.as_object().is_none_or(|v| v.len() != 3)
            || allow.iter().enumerate().any(|(j, v)| {
                !v.as_str().is_some_and(|v| RELATIONS.contains(&v)) || allow[..j].contains(v)
            })
        {
            return Err(format!("contacts[{i}]: expected first, second and distinct allowed relations {RELATIONS:?}"));
        }
        let result = pair(&frame, check, &mut work).map_err(|e| format!("contacts[{i}]: {e}"))?;
        if !allow.contains(&result["relation"]) {
            return Err(format!(
                "contacts[{i}]: {result} outside allowed relations {}",
                check["allow"]
            ));
        }
        reports.push(result);
    }
    Ok(Value::Array(reports))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surface_relation_uses_dimensions_and_world_transform() {
        let mut s = super::super::tests::scene();
        s["parts"]["other"] = s["parts"]["base"].clone();
        let args = json!({"first":"base","second":"other"});
        for (offset, relation) in [
            ([9, 0, 0], "separate"),
            ([8, 6, 4], "touch"),
            ([8, 0, 0], "coplanar"),
            ([6, 2, 1], "crossing"),
        ] {
            s["parts"]["other"]["position"] = json!(offset);
            s["parts"]["other"]["parent"] = json!("base");
            let result = report(&s, &args).unwrap();
            assert_eq!(result["relation"], relation, "{result}");
            assert_eq!(result["triangles"].is_null(), relation == "separate");
        }
        s["parts"]["other"]["dimensions"] = json!([1, 1, 1]);
        s["parts"]["other"]["position"] = json!([0, 0, 0]);
        assert_eq!(report(&s, &args).unwrap()["relation"], "separate");
        assert!(report(&s, &json!({"first":"base","second":"base"})).is_err());
        assert!(report(&s, &json!({"first":"base","second":"missing"})).is_err());
    }
}
