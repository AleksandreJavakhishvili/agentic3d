//! Closed solids from planar contours. Validate in source coordinates and
//! check cap winding again on the actual GLB vertex representation.
mod footprint;
use super::{asset::cross, present, Geometry, Vector};
pub(super) use footprint::outline;
use serde::Deserialize;
use serde_json::{json, Value};
type Point = [f64; 2];

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Extrude {
    polygon: Vec<Point>,
    #[serde(default)]
    holes: Vec<Vec<Point>>,
    #[serde(default = "default_depth")]
    depth: f64,
    #[serde(default)]
    bevel: f64,
    #[serde(default, deserialize_with = "present")]
    crease_angle: Option<f64>,
}

fn default_depth() -> f64 {
    1.
}

pub(super) fn defaults(shape: &mut Value) {
    if let Some(fields) = shape.as_object_mut() {
        fields.entry("depth").or_insert(json!(default_depth()));
        fields.entry("bevel").or_insert(json!(0.));
    }
}

impl Extrude {
    pub(super) fn geometry(&self) -> Result<Geometry, String> {
        if self
            .crease_angle
            .is_some_and(|angle| !(0.0..=180.).contains(&angle))
        {
            return Err("Expected creaseAngle between 0 and 180 degrees".into());
        }
        let rings = footprint::rings(&self.polygon, &self.holes, self.bevel, self.depth)?;
        let mut holes = Vec::new();
        let mut wall = Vec::new();
        let mut cap = Vec::new();
        let mut edges = Vec::new();
        for (ring, (outer, inset)) in rings.into_iter().enumerate() {
            let start = cap.len();
            if ring != 0 {
                holes.push(start);
            }
            let n = outer.len();
            edges.extend((0..n).map(|i| (start + i, start + (i + 1) % n)));
            wall.extend(outer);
            cap.extend(inset);
        }
        let n = cap.len();
        let mut source = Vec::new();
        let mut layer = |points: &[Point], z: f64| {
            source.extend(points.iter().map(|&[x, y]| [x, y, z]));
        };
        // Keep bottom and top first, as in the source topology used for CAD.
        layer(&cap, 0.);
        layer(&cap, self.depth);
        let mut layers = vec![0];
        if self.bevel > 0. {
            layer(&wall, self.bevel);
            layer(&wall, self.depth - self.bevel);
            layers.extend([2 * n, 3 * n]);
        }
        layers.push(n);
        let mut min = [f64::INFINITY; 3];
        let mut max = [f64::NEG_INFINITY; 3];
        for p in &source {
            for k in 0..3 {
                min[k] = min[k].min(p[k]);
                max[k] = max[k].max(p[k]);
            }
        }
        let extent: Vector = std::array::from_fn(|k| max[k] - min[k]);
        let mut mesh = Geometry::default();
        mesh.positions = source
            .iter()
            .map(|v| std::array::from_fn(|k| ((v[k] - min[k]) / extent[k] - 0.5) as f32))
            .collect();
        stitch(&mut mesh, &cap, &holes, &edges, &layers)?;
        if let Some(angle) = self.crease_angle {
            return super::crease::split(mesh, &source, extent, angle);
        }
        super::projection::fill_normals(&mut mesh);
        Ok(mesh)
    }
}

/// Join corresponding wall loops then fill both ends, shared by the plate
/// generator and arbitrary polygon extrusions. Layer offsets run bottom to top.
pub(super) fn stitch(
    mesh: &mut Geometry,
    cap: &[Point],
    holes: &[usize],
    edges: &[(usize, usize)],
    layers: &[usize],
) -> Result<(), String> {
    let n = cap.len();
    for pair in layers.windows(2) {
        let (lo, hi) = (pair[0], pair[1]);
        if mesh.positions[lo][2] >= mesh.positions[hi][2] {
            return Err("Extrusion layers collapse at mesh precision".into());
        }
        for &(i, j) in edges {
            if mesh.positions[lo + i] == mesh.positions[lo + j]
                || mesh.positions[hi + i] == mesh.positions[hi + j]
            {
                return Err("Collapsed extrusion edge".into());
            }
            mesh.indices
                .extend([lo + i, lo + j, hi + j, lo + i, hi + j, hi + i].map(|k| k as u32));
        }
    }
    let top = layers[layers.len() - 1];
    // Retry aligned hole bridges along different sweep axes. Positive area is
    // required on both the original cap and the normalized float32 mesh.
    for angle in [0_f64, 0.413, 1.17] {
        let (s, c) = angle.sin_cos();
        let coords: Vec<_> = cap
            .iter()
            .flat_map(|&[x, y]| [x * c - y * s, x * s + y * c])
            .collect();
        let Ok(indices) = earcutr::earcut(&coords, holes, 2) else {
            continue;
        };
        if indices.len() != 3 * (n + 2 * holes.len() - 2)
            || indices.chunks_exact(3).any(|t| {
                let ids = [t[0], t[1], t[2]];
                let [a, b, c] = ids.map(|i| [cap[i][0], cap[i][1], 0.]);
                let [p, q, r] = ids.map(|i| mesh.positions[i].map(f64::from));
                cross(a, b, c)[2] <= 0. || cross(p, q, r)[2] <= 0.
            })
        {
            continue;
        }
        for t in indices.chunks_exact(3) {
            let (a, b, c) = (t[0], t[1], t[2]);
            mesh.indices
                .extend([c, b, a, a + top, b + top, c + top].map(|i| i as u32));
        }
        return Ok(());
    }
    Err("Could not triangulate cap at mesh precision".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn ring(bevel: f64) -> Extrude {
        serde_json::from_value(json!({"polygon":[[10,20],[10,24],[18,24],[18,20]],
        "holes":[[[13,21],[15,21],[15,23],[13,23]]],"depth":2,"bevel":bevel}))
        .unwrap()
    }

    #[test]
    fn beveled_hole_has_closed_outward_shell_and_expected_volume() {
        for bevel in [0., 0.25] {
            let geometry = ring(bevel).geometry().unwrap();
            let mut edges = BTreeSet::new();
            let mut volume = 0.;
            for t in geometry.indices.chunks_exact(3) {
                let [a, b, c] =
                    [t[0], t[1], t[2]].map(|i| geometry.positions[i as usize].map(f64::from));
                let n = cross(a, b, c);
                assert!(n.iter().any(|&v| v != 0.));
                volume += a[2] * n[2] * 0.5;
                for k in 0..3 {
                    assert!(edges.insert((t[k], t[(k + 1) % 3])));
                }
            }
            assert!(edges.iter().all(|&(a, b)| edges.contains(&(b, a))));
            // At inset t the section is (8-2t)(4-2t)-(2+2t)^2 = 28-32t.
            let expected = (56. - 32. * bevel * bevel) / 64.;
            assert!((volume - expected).abs() < 1e-7, "{volume}");
            assert_eq!(geometry.normals.len(), geometry.positions.len());
        }
    }

    #[test]
    fn rejects_collapsed_layers_and_bad_crease() {
        assert!(ring(1e-12).geometry().is_err());
        let mut input = ring(0.);
        input.crease_angle = Some(180.1);
        assert!(input.geometry().is_err());
    }

    #[test]
    fn pendant_loads_without_converting_shapes_to_assets() {
        let original = include_str!("../../../examples/openwork.json");
        let scene = super::super::parse(original).unwrap();
        let frame = super::super::evaluate(&scene, None).unwrap();
        assert_eq!(frame.instances.len(), scene.parts.len());
        for mesh in frame.meshes.values() {
            assert!(mesh.positions.iter().flatten().all(|x| x.is_finite()));
            assert!(mesh.normals.iter().flatten().all(|x| x.is_finite()));
        }
    }
}
