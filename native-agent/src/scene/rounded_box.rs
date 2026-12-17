//! Match Three.js RoundedBoxGeometry and the SDK's first-seen seam welding.
pub(super) mod wrap;
use super::{Asset, Geometry, Vector};
use agentic3d_geometry::Mesh;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct RoundedBox {
    size: Vector,
    radius: f64,
    segments: f64,
}

impl Default for RoundedBox {
    fn default() -> Self {
        Self {
            size: [1.; 3],
            radius: 0.1,
            segments: 5.,
        }
    }
}

pub(super) fn defaults(shape: &mut Value) {
    let b = RoundedBox::default();
    let obj = shape.as_object_mut().unwrap();
    obj.entry("size").or_insert(json!(b.size));
    obj.entry("radius").or_insert(json!(b.radius));
    obj.entry("segments").or_insert(json!(b.segments as usize));
}

impl RoundedBox {
    fn validate(&self) -> Result<(), String> {
        if self
            .size
            .iter()
            .chain([&self.radius])
            .any(|v| !(0.001..=10000.).contains(v))
        {
            return Err("Rounded box size and radius must be in [0.001, 10000]".into());
        }
        if self.size.iter().any(|&side| 2. * self.radius >= side) {
            return Err("Radius must be below half the shortest side".into());
        }
        if !(1.0..=16.).contains(&self.segments) || self.segments.fract() != 0. {
            return Err("Rounded box segments must be an integer in [1, 16]".into());
        }

        Ok(())
    }
    pub(super) fn geometry(&self) -> Result<Geometry, String> {
        self.validate()?;
        let n = 2 * self.segments as usize + 1;
        let mut mesh = Mesh::default();
        let mut seen = HashMap::with_capacity(6 * n * n + 2);
        let step = 1. / n as f64;
        // BoxGeometry stores the unit cube in Float32Array before rounding.
        let coord = |i: usize| (i as f64 * step - 0.5) as f32 as f64;
        let inner = self.size.map(|side| side * 0.5 - self.radius);
        for face in 0..6 {
            let mut vertex = |i, j| {
                let (u, v) = (coord(i), coord(j));
                let p = match face {
                    0 => [0.5, -v, -u],
                    1 => [-0.5, -v, u],
                    2 => [u, 0.5, v],
                    3 => [u, -0.5, -v],
                    4 => [u, -v, 0.5],
                    _ => [-u, -v, -0.5],
                };
                let d = p.map(|x| x - x.signum() * 0.5 * step);
                let inv = 1. / (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
                let normal = d.map(|x| x * inv);
                let point: [f32; 3] = std::array::from_fn(|k| {
                    (inner[k] * p[k].signum() + normal[k] * self.radius) as f32
                });
                let key = point.map(|x| if x == 0. { 0 } else { x.to_bits() });
                *seen.entry(key).or_insert_with(|| {
                    let index = mesh.positions.len() as u32;
                    mesh.positions.push(point);
                    mesh.normals.push(normal.map(|x| x as f32));
                    index
                })
            };
            for j in 0..n {
                for i in 0..n {
                    let a = vertex(i, j);
                    let b = vertex(i, j + 1);
                    let d = vertex(i + 1, j);
                    let c = vertex(i + 1, j + 1);
                    mesh.indices.extend([a, b, d, b, c, d]);
                }
            }
        }
        if seen.len() != 6 * n * n + 2 {
            return Err("Rounded box exceeds mesh precision".into());
        }
        Asset::from(mesh).geometry()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{asset::cross, generators::Profile, normalize};

    #[test]
    fn defaults_match_inline_geometry() {
        let mut scene =
            json!({"generator":"assembly","parameters":{},"shapes":{"tile":{"kind":"roundedBox"}}});
        let inline: Profile = serde_json::from_value(scene["shapes"]["tile"].clone()).unwrap();
        normalize(&mut scene).unwrap();
        assert_eq!(
            scene["shapes"]["tile"],
            json!({"kind":"roundedBox","size":[1.,1.,1.],"radius":0.1,"segments":5})
        );
        let mesh = inline.geometry().unwrap();
        assert_eq!(mesh.positions.len(), 6 * 11 * 11 + 2);
        assert_eq!(&mesh.indices[..6], &[0, 1, 2, 1, 3, 2]);
    }

    #[test]
    fn closed_with_outward_normals() {
        for segments in [1, 3, 16] {
            let mesh = RoundedBox {
                size: [118., 78., 6.],
                radius: 2.,
                segments: segments as f64,
            }
            .geometry()
            .unwrap();
            let n = 2 * segments + 1;
            assert_eq!(mesh.positions.len(), 6 * n * n + 2);
            assert_eq!(mesh.normals.len(), mesh.positions.len());
            assert_eq!(mesh.indices.len(), 36 * n * n);
            let mut edges = std::collections::HashSet::new();
            for t in mesh.indices.chunks_exact(3) {
                let point = |i: usize| mesh.positions[t[i] as usize].map(f64::from);
                let face = cross(point(0), point(1), point(2));
                for k in 0..3 {
                    let a = t[k];
                    let b = t[(k + 1) % 3];
                    assert!(edges.insert((a, b)));
                    let normal = mesh.normals[a as usize];
                    assert!((0..3).map(|i| face[i] * f64::from(normal[i])).sum::<f64>() > 0.);
                }
            }
            assert!(edges.iter().all(|&(a, b)| edges.contains(&(b, a))));
        }
    }

    #[test]
    fn rejects_invalid_shapes_and_collapsed_vertices() {
        for fields in [
            json!({"size":[1,2]}),
            json!({"size":[1,1,10001]}),
            json!({"radius":0.0009}),
            json!({"radius":null}),
            json!({"size":[2,1,3],"radius":0.5}),
            json!({"segments":0}),
            json!({"segments":17}),
            json!({"segments":2.5}),
            json!({"extra":true}),
        ] {
            let mut shape = fields.clone();
            shape["kind"] = json!("roundedBox");
            assert!(
                serde_json::from_value::<Profile>(shape).map_or(true, |p| p.geometry().is_err()),
                "{fields}"
            );
        }
        let tiny = RoundedBox {
            size: [10000.; 3],
            radius: 0.001,
            segments: 16.,
        };
        assert!(matches!(tiny.geometry(), Err(e) if e.contains("precision")));
    }
}
