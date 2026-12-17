//! Perforated plates share their layout and conservative web checks with Wasm.
use super::{present, Geometry, Object, Vector};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Plate {
    pub size: Vector,
    #[serde(default)]
    round: bool,
    bores: Vec<Object<Bore>>,
    #[serde(default = "segments")]
    segments: u32,
    #[serde(default)]
    bevel: f64,
    #[serde(default)]
    min_web: f64,
}
fn segments() -> u32 {
    24
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bore {
    diameter: f64,
    #[serde(default)]
    at: [f64; 2],
    #[serde(default, deserialize_with = "present")]
    pattern: Option<Object<Pattern>>,
}
#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields, rename_all_fields = "camelCase")]
enum Pattern {
    Circle {
        count: u32,
        pitch_diameter: f64,
        #[serde(default)]
        start_degrees: f64,
    },
    Grid {
        columns: u32,
        rows: u32,
        pitch: [f64; 2],
    },
}

pub(super) fn defaults(shape: &mut Value) {
    let Some(obj) = shape.as_object_mut() else {
        return;
    };
    obj.entry("segments").or_insert(json!(segments()));
    obj.entry("round").or_insert(json!(false));
    obj.entry("bevel").or_insert(json!(0));
    obj.entry("minWeb").or_insert(json!(0));
    if let Some(bores) = obj.get_mut("bores").and_then(Value::as_array_mut) {
        for bore in bores.iter_mut().filter_map(Value::as_object_mut) {
            bore.entry("at").or_insert(json!([0, 0]));
            if let Some(pattern) = bore.get_mut("pattern").and_then(Value::as_object_mut) {
                if pattern.contains_key("count") {
                    pattern.entry("startDegrees").or_insert(json!(0));
                }
            }
        }
    }
}

fn length(n: f64) -> bool {
    (0.001..=10000.).contains(&n)
}
impl Plate {
    pub(super) fn geometry(&self) -> Result<Geometry, String> {
        let [w, h, d] = self.size;
        let n = self.segments as usize;
        if !self.size.into_iter().all(length)
            || !(1..=32).contains(&self.bores.len())
            || self.min_web > 10000.
        {
            return Err("Invalid plate dimensions, web or group count".into());
        }
        let mut packet = vec![
            w,
            h,
            d,
            self.bevel,
            self.min_web,
            n as f64,
            self.bores.len() as f64,
            self.round as u8 as f64,
        ];
        for Object(b) in &self.bores {
            let [x, y] = b.at;
            if !length(b.diameter) || x.abs() > 10000. || y.abs() > 10000. {
                return Err("Invalid bore dimensions".into());
            }
            let dia = b.diameter;
            packet.extend(match &b.pattern {
                None => [0., x, y, dia, 0., 0., 0., 0.],
                Some(Object(Pattern::Circle {
                    count,
                    pitch_diameter,
                    start_degrees,
                })) if length(*pitch_diameter) && start_degrees.abs() <= 360. => [
                    1.,
                    x,
                    y,
                    dia,
                    *count as f64,
                    *pitch_diameter,
                    *start_degrees,
                    0.,
                ],
                Some(Object(Pattern::Grid {
                    columns,
                    rows,
                    pitch,
                })) if pitch.iter().copied().all(length) => [
                    2.,
                    x,
                    y,
                    dia,
                    *columns as f64,
                    *rows as f64,
                    pitch[0],
                    pitch[1],
                ],
                _ => return Err("Invalid plate pattern".into()),
            });
        }
        let start = packet.len();
        packet.resize(start + 4 + 2048, 0.);
        let code = agentic3d_geometry::plate::run(&mut packet);
        let out = &packet[start..];
        match code {
            0 => (),
            -2 => return Err("Plate exceeds 32 holes or 1024 vertices per layer".into()),
            -3 => {
                let neighbor = if out[3] < 0. {
                    "boundary".into()
                } else {
                    out[3].to_string()
                };
                return Err(format!(
                    "Plate hole {} to {neighbor} has web lower bound {} mm. Require positive clearance and at least {} mm",
                    out[2], out[1], self.min_web
                ));
            }
            -4 => return Err("Plate bevel must be below half the depth".into()),
            _ => return Err("Invalid plate layout".into()),
        }
        let outer = if self.round { n } else { 4 };
        let count = out[0] as usize;
        let total = outer + n * count;
        let holes: Vec<_> = (0..count).map(|i| outer + i * n).collect();
        let mut wall = Vec::with_capacity(total);
        let mut cap = Vec::with_capacity(total);
        let mut edges = Vec::with_capacity(total);
        for (ring, first) in std::iter::once(0).chain(holes.iter().copied()).enumerate() {
            let len = if ring == 0 { outer } else { n };
            let xy = |i: usize| [out[4 + 2 * i], out[5 + 2 * i]];
            // Opposite samples recover each bore center. Regular polygon corners
            // move by the bevel divided by the cosine of half a segment.
            let center: [f64; 2] =
                std::array::from_fn(|k| (xy(first)[k] + xy(first + len / 2)[k]) * 0.5);
            for i in 0..len {
                let p = xy(first + i);
                let q = if ring == 0 && !self.round {
                    p.map(|a| a - self.bevel * a.signum())
                } else {
                    let [x, y] = [p[0] - center[0], p[1] - center[1]];
                    let scale = self.bevel / (x.hypot(y) * (std::f64::consts::PI / n as f64).cos());
                    let sign = if ring == 0 { -1. } else { 1. };
                    [p[0] + sign * scale * x, p[1] + sign * scale * y]
                };
                let normalize = |[x, y]: [f64; 2]| [(x / w) as f32, (y / h) as f32];
                wall.push(normalize(p));
                cap.push(normalize(q));
                let (a, b) = (first + i, first + (i + 1) % len);
                edges.push(if ring == 0 { (a, b) } else { (b, a) });
            }
        }
        let mut g = Geometry::default();
        let mut layer = |points: &[[f32; 2]], z: f32| {
            g.positions.extend(points.iter().map(|&[x, y]| [x, y, z]));
        };
        layer(&cap, -0.5);
        if self.bevel > 0. {
            let z = (0.5 - self.bevel / d) as f32;
            if z >= 0.5 || z <= 0. {
                return Err("Plate bevel collapses at mesh precision".into());
            }
            layer(&wall, -z);
            layer(&wall, z);
        }
        layer(&cap, 0.5);
        let top = g.positions.len() - total;
        for base in (0..top).step_by(total) {
            for &(i, j) in &edges {
                let (a, b) = (base + i, base + j);
                if g.positions[a] == g.positions[b] {
                    return Err("Collapsed plate edge".into());
                }
                g.indices
                    .extend([a, b, b + total, a, b + total, a + total].map(|v| v as u32));
            }
        }
        // Retry aligned hole bridges along different sweep axes. Check winding
        // on the actual float32 GLB coordinates before accepting either cap.
        for angle in [0_f64, 0.413, 1.17] {
            let (s, c) = angle.sin_cos();
            let coords: Vec<_> = cap
                .iter()
                .flat_map(|p| {
                    let [x, y] = p.map(f64::from);
                    [x * c - y * s, x * s + y * c]
                })
                .collect();
            let Ok(indices) = earcutr::earcut(&coords, &holes, 2) else {
                continue;
            };
            if indices.len() != 3 * (total + 2 * count - 2)
                || indices.chunks_exact(3).any(|t| {
                    let [a, b, c] = [t[0], t[1], t[2]].map(|i| g.positions[i].map(f64::from));
                    super::asset::cross(a, b, c)[2] <= 0.
                })
            {
                continue;
            }
            for t in indices.chunks_exact(3) {
                let (a, b, c) = (t[0], t[1], t[2]);
                g.indices
                    .extend([c, b, a, a + top, b + top, c + top].map(|v| v as u32));
            }
            return Ok(g);
        }
        Err("Could not triangulate plate at mesh precision".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn closed_outward_shells() {
        for (round, bevel, bores, holes) in [
            (
                true,
                0.35,
                json!([{"diameter":18},{"diameter":5,"pattern":{"count":8,"pitchDiameter":44}}]),
                9,
            ),
            (
                false,
                0.,
                json!([{"diameter":4,"pattern":{"columns":4,"rows":3,"pitch":[9,8]}}]),
                12,
            ),
            (false, 0.3, json!([{"diameter":4,"at":[4,5]}]), 1),
        ] {
            let plate: Plate = serde_json::from_value(
                json!({"size":[60,60,5],"round":round,"bevel":bevel,"bores":bores}),
            )
            .unwrap();
            let g = plate.geometry().unwrap();
            let mut edges = HashMap::new();
            let mut volume = 0.;
            for tri in g.indices.chunks_exact(3) {
                for i in 0..3 {
                    let edge = (tri[i], tri[(i + 1) % 3]);
                    assert!(
                        edges.insert(edge, ()).is_none(),
                        "Repeated directed edge {edge:?}"
                    );
                }
                let [a, b, c] =
                    [tri[0], tri[1], tri[2]].map(|i| g.positions[i as usize].map(f64::from));
                let normal = super::super::asset::cross(a, b, c);
                assert_ne!(normal, [0.; 3]);
                volume += a[2] * normal[2] / 2.;
            }
            assert!(edges.keys().all(|&(a, b)| edges.contains_key(&(b, a))));
            assert_eq!(
                g.positions.len() + g.indices.len() / 3 + 2 * holes,
                edges.len() / 2 + 2
            );
            assert!((0.5..1.).contains(&volume));
            if bevel == 0. {
                let bore_area = 12. * 2. * 2. * (std::f64::consts::TAU / 24.).sin();
                assert!((volume - (1. - holes as f64 * bore_area / 3600.)).abs() < 1e-6);
            }
        }
    }

    #[test]
    fn rejects_invalid_plate_geometry() {
        let mut scene: Value =
            serde_json::from_str(include_str!("../../../examples/flange.json")).unwrap();
        for (path, value) in [
            ("/parts/part1/dimensions/1", json!(59)),
            ("/shapes/part1/minWeb", json!(10)),
            ("/shapes/part1/bevel", json!(2.5)),
            ("/shapes/part1/bores/1/pattern/count", json!(32)),
            ("/shapes/part1/bores/1/pattern/pitchDiameter", json!(16)),
            ("/shapes/part1/bores/1/pattern/startDegrees", json!(361)),
        ] {
            let old = scene.pointer_mut(path).unwrap().take();
            *scene.pointer_mut(path).unwrap() = value;
            assert!(
                crate::scene::glb::export(&scene.to_string(), None, None).is_err(),
                "{path}"
            );
            *scene.pointer_mut(path).unwrap() = old;
        }
    }
}
