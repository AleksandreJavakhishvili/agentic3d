//! Bake a strip over the top and shoulders into a parented extrusion.
use super::Vector;
use crate::scene::generators::Profile;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Axis {
    X,
    Y,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wrap {
    #[serde(rename = "shape")]
    _shape: String,
    parent: String,
    material: String,
    along: Axis,
    width: f64,
    thickness: f64,
    #[serde(default)]
    offset: f64,
    degrees: f64,
}

pub(in crate::scene) fn expand(scene: &mut Value) -> Result<(), String> {
    let Some(parts) = scene["parts"].as_object() else {
        return Ok(());
    };
    let names: Vec<_> = parts
        .iter()
        .filter(|(_, p)| p["shape"] == "wrap")
        .map(|(k, _)| k.clone())
        .collect();
    for name in names {
        if scene["shapes"].get(&name).is_some() {
            return Err(format!("Wrap {name} needs an unused shape name"));
        }
        let spec =
            Wrap::deserialize(&scene["parts"][&name]).map_err(|e| format!("Wrap {name}: {e}"))?;
        let (part, shape) = spec
            .build(scene, &name)
            .map_err(|e| format!("Wrap {name}: {e}"))?;
        scene["parts"][&name] = part;
        scene["shapes"][&name] = shape;
    }
    Ok(())
}

impl Wrap {
    fn build(&self, scene: &Value, name: &str) -> Result<(Value, Value), String> {
        let parent = &scene["parts"][&self.parent];
        let asset = parent["asset"]
            .as_str()
            .ok_or("Expected roundedBox parent")?;
        let source = &scene["shapes"][asset];
        if parent["shape"] != "procedural" || source["kind"] != "roundedBox" {
            return Err("Expected roundedBox parent".into());
        }
        let Profile::RoundedBox(b) = Profile::deserialize(source).map_err(|e| e.to_string())?
        else {
            return Err("Expected roundedBox parent".into());
        };
        b.validate()?;
        let dimensions = Vector::deserialize(&parent["dimensions"]).map_err(|e| e.to_string())?;
        if dimensions != b.size {
            return Err("Parent dimensions must match roundedBox size".into());
        }
        let (run, across, rotation) = match self.along {
            Axis::Y => (1, 0, [90, 90, 0]),
            Axis::X => (0, 1, [90, 0, 0]),
        };
        let inner = b.size.map(|size| size * 0.5 - b.radius);
        if !(0.001..=10000.).contains(&self.width)
            || self.offset.abs() + self.width * 0.5 > inner[across]
        {
            return Err("Width and offset must fit between the side fillets".into());
        }
        if !(0.001..b.radius).contains(&self.thickness) || !(1.0..=90.).contains(&self.degrees) {
            return Err(
                "Expected 1–90 degrees and thickness >= 0.001 below the bend radius".into(),
            );
        }
        // Follow the cube grid used by rounded_box. On each quarter circle
        // the top and side faces meet at 45 degrees. Clip the last chord
        // instead of projecting past the tessellated parent surface.
        let n = b.segments as usize;
        let angle = self.degrees.to_radians();
        let mut arc = vec![[0., 1.]];
        for i in 1..=2 * n {
            let (x, z) = if i <= n { (i, n) } else { (n, 2 * n - i) };
            let theta = (x as f64).atan2(z as f64);
            let (s, c) = theta.sin_cos();
            if theta > angle + 1e-10 {
                let [u, v] = *arc.last().unwrap();
                let (a, b) = angle.sin_cos();
                let k = (v * a - u * b) / ((s - u) * b - (c - v) * a);
                arc.push([u + k * (s - u), v + k * (c - v)]);
                break;
            }
            arc.push([s, c]);
            if theta >= angle - 1e-10 {
                break;
            }
        }
        let mut polygon = Vec::new();
        let half = self.thickness * 0.5;
        // Inner chords lie inside the parent. On the densest profiles
        // coarsen only the buried wall to keep the 128-point contour limit.
        for (side, r, reverse) in [
            (-1., b.radius + half, true),
            (1., b.radius + half, false),
            (1., b.radius - half, true),
            (-1., b.radius - half, false),
        ] {
            for j in 0..arc.len() {
                let k = if reverse { arc.len() - 1 - j } else { j };
                if arc.len() > 32 && r < b.radius && (k == 1 || k == arc.len() - 2) {
                    continue;
                }
                let [s, c] = arc[k];
                polygon.push([side * (inner[run] + r * s), r * c]);
            }
        }
        let extent = polygon.iter().map(|p| p[0].abs()).fold(0., f64::max);
        let bottom = polygon.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min);
        let top = b.radius + half;
        let mut position = [0.; 3];
        position[across] = self.offset;
        position[2] = inner[2] + (bottom + top) * 0.5;
        Ok((
            json!({"shape":"procedural","asset":name,"parent":self.parent,"material":self.material,
                    "position":position,"rotation":rotation,"dimensions":[extent*2.,top-bottom,self.width]}),
            json!({"kind":"extrude","polygon":polygon,"depth":self.width,"creaseAngle":60,"bevel":0}),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{self, dot, evaluate, normalize, parse};

    fn sample() -> Value {
        let mut s = scene::tests::scene();
        s["shapes"] =
            json!({"body":{"kind":"roundedBox","size":[24,16,10],"radius":3,"segments":8}});
        s["parts"] = json!({
            "body":{"shape":"procedural","asset":"body","position":[12,8,10],"dimensions":[24,16,10],"rotation":[25,-45,75],"material":"clay"},
            "trim":{"shape":"wrap","parent":"body","along":"x","material":"clay","offset":2,"width":2,"thickness":0.4,"degrees":90}
        });
        s
    }

    #[test]
    fn follows_rotated_parent_on_both_axes() {
        for (axis, run, across) in [("x", 0, 1), ("y", 1, 0)] {
            let mut s = sample();
            s["parts"]["trim"]["along"] = json!(axis);
            normalize(&mut s).unwrap();
            let saved = s.clone();
            normalize(&mut s).unwrap();
            assert_eq!(s, saved);
            let scene = parse(&s.to_string()).unwrap();
            let frame = evaluate(&scene, None).unwrap();
            let parent = frame.instances.iter().find(|p| p.name == "body").unwrap();
            let trim = frame.instances.iter().find(|p| p.name == "trim").unwrap();
            let mesh = &frame.meshes[&trim.mesh];
            let mut top = 0_f64;
            let mut reach = 0_f64;
            for &point in &mesh.positions {
                let world = trim.pose.position(point, trim.dimensions);
                let delta = std::array::from_fn(|i| world[i] - parent.pose.origin[i]);
                let local = parent.pose.axes.map(|a| dot(delta, a));
                assert!(((local[across] - 2.).abs() - 1.).abs() < 1e-5);
                top = top.max(local[2]);
                reach = reach.max(local[run].abs());
            }
            assert!((top - 5.2).abs() < 1e-5);
            assert!((reach - parent.dimensions[run] * 0.5 - 0.2).abs() < 1e-5);
        }
    }

    #[test]
    fn partial_and_full_shoulders_fit_extrusion_limits() {
        for segments in [1, 5, 16] {
            for angle in [1, 31, 45, 60, 89, 90] {
                let mut s = sample();
                s["shapes"]["body"]["segments"] = json!(segments);
                s["parts"]["trim"]["degrees"] = json!(angle);
                normalize(&mut s).unwrap();
                scene::counts(&s.to_string()).unwrap();
            }
        }
    }

    #[test]
    fn rejects_invalid_wraps_and_shape_collisions() {
        for (pointer, value) in [
            ("/parts/trim/offset", json!(5)),
            ("/parts/trim/degrees", json!(91)),
            ("/parts/trim/thickness", json!(0)),
            ("/parts/trim/parent", json!("absent")),
            ("/parts/body/dimensions/0", json!(5)),
            ("/shapes/body/segments", json!(17)),
        ] {
            let mut s = sample();
            *s.pointer_mut(pointer).unwrap() = value;
            assert!(normalize(&mut s).is_err(), "{pointer}");
        }
        let mut s = sample();
        s["shapes"]["trim"] = json!({"kind":"roundedBox"});
        assert!(normalize(&mut s).is_err());
    }
}
