//! Source-space indexed geometry. Validate at the same precision as GLB.
pub(super) mod heightfield;
pub(super) mod lathe;
pub(super) mod loft;
pub(super) mod obj;
pub(super) mod sweep;

// Join two equally sampled loops, allowing a pole on either end.
fn bridge(indices: &mut Vec<u32>, (a, n): (u32, u32), (b, m): (u32, u32)) {
    let count = n.max(m);
    for i in 0..count {
        let j = (i + 1) % count;
        if n > 1 {
            indices.extend([a + i, a + j, b + j % m]);
        }
        if m > 1 {
            indices.extend([a + i % n, b + j, b + i]);
        }
    }
}
const MAX_VERTICES: usize = 100_000;
const MAX_TRIANGLES: usize = 200_000;
const MAX_COORDINATE: f64 = 1e12;
use super::{present, Geometry, Object, Vector};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bounds {
    min: Vector,
    extent: Vector,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Asset {
    positions: Vec<f64>,
    indices: Vec<u32>,
    #[serde(default, deserialize_with = "present")]
    normals: Option<Vec<f64>>,
    #[serde(default, deserialize_with = "present")]
    reference: Option<Object<Bounds>>,
}

pub(super) fn cross(a: Vector, b: Vector, c: Vector) -> Vector {
    std::array::from_fn(|i| {
        let j = (i + 1) % 3;
        let k = (i + 2) % 3;
        (b[j] - a[j]) * (c[k] - a[k]) - (b[k] - a[k]) * (c[j] - a[j])
    })
}
pub(super) fn unit(n: Vector) -> Option<Vector> {
    let len = n[0].hypot(n[1]).hypot(n[2]);
    (len > 0.).then(|| n.map(|x| x / len))
}
fn triple(v: &[f64], i: u32) -> Vector {
    let k = i as usize * 3;
    [v[k], v[k + 1], v[k + 2]]
}
impl Asset {
    pub(super) fn placement(&self) -> Result<(Vector, Vector), String> {
        let bounds = self.bounds()?;
        let center = std::array::from_fn(|i| bounds.min[i] + 0.5 * bounds.extent[i]);
        Ok((center, bounds.extent))
    }

    fn bounds(&self) -> Result<Bounds, String> {
        let n = self.positions.len();
        if !(9..=3 * MAX_VERTICES).contains(&n)
            || !n.is_multiple_of(3)
            || !(3..=3 * MAX_TRIANGLES).contains(&self.indices.len())
            || !self.indices.len().is_multiple_of(3)
        {
            return Err("Expected XYZ and triangle triples within mesh limits".into());
        }
        if self
            .positions
            .iter()
            .chain(self.normals.iter().flatten())
            .any(|x| x.abs() > MAX_COORDINATE)
        {
            return Err("Mesh component exceeds coordinate limit".into());
        }
        let Bounds { min, extent } = if let Some(Object(b)) = &self.reference {
            if b.min.iter().any(|x| x.abs() > MAX_COORDINATE)
                || b.extent.iter().any(|x| !(0.001..=10000.).contains(x))
            {
                return Err("Invalid reference bounds".into());
            }
            Bounds {
                min: b.min,
                extent: b.extent,
            }
        } else {
            let mut min = [f64::INFINITY; 3];
            let mut max = [f64::NEG_INFINITY; 3];
            for (i, &x) in self.positions.iter().enumerate() {
                min[i % 3] = min[i % 3].min(x);
                max[i % 3] = max[i % 3].max(x);
            }
            Bounds {
                min,
                extent: std::array::from_fn(|k| max[k] - min[k]),
            }
        };
        Ok(Bounds { min, extent })
    }
    fn centered(&self, Bounds { min, extent }: Bounds) -> impl Iterator<Item = Vector> + '_ {
        self.positions.chunks_exact(3).map(move |v| {
            std::array::from_fn(|k| {
                if extent[k] == 0. {
                    0.
                } else {
                    (v[k] - min[k]) / extent[k] - 0.5
                }
            })
        })
    }
    pub(super) fn surface(&self) -> Result<(Vec<Vector>, &[u32]), String> {
        Ok((self.centered(self.bounds()?).collect(), &self.indices))
    }
    pub(super) fn geometry(&self) -> Result<Geometry, String> {
        let n = self.positions.len();
        let bounds = self.bounds()?;
        let extent = bounds.extent;
        let positions: Vec<[f32; 3]> = self.centered(bounds).map(|p| p.map(|x| x as f32)).collect();
        for (index, t) in self.indices.chunks_exact(3).enumerate() {
            let point = |i: u32| {
                positions
                    .get(i as usize)
                    .map(|v| v.map(f64::from))
                    .ok_or_else(|| format!("Vertex index out of range in triangle {index}"))
            };
            if cross(point(t[0])?, point(t[1])?, point(t[2])?) == [0.; 3] {
                return Err(format!("Degenerate triangle {index} at mesh precision"));
            }
        }
        let mut normals = Vec::new();
        if let Some(values) = &self.normals {
            if values.len() != n {
                return Err("Expected one normal per vertex".into());
            }
            for normal in values.chunks_exact(3) {
                let v = unit([normal[0], normal[1], normal[2]]).ok_or("Zero normal")?;
                // Inverse transpose of the per-axis normalization. Flat axes only translate.
                let transformed = unit(std::array::from_fn(|i| {
                    if extent[i] == 0. {
                        v[i]
                    } else {
                        v[i] * extent[i]
                    }
                }))
                .ok_or("Normal underflow")?;
                normals.push(transformed.map(|x| x as f32));
            }
        }
        Ok(Geometry {
            positions,
            normals,
            indices: self.indices.clone(),
        })
    }

    pub(super) fn audit(&self, name: &str) -> Value {
        // Split indices denote deliberate seams, even at coincident positions.
        let mut edges = HashMap::new();
        let (mut degenerate, mut opposing, mut triangles) = (0, 0, 0);
        let mut examples = Vec::new();
        for (i, t) in self.indices.chunks_exact(3).enumerate() {
            let [a, b, c] = [t[0], t[1], t[2]].map(|j| triple(&self.positions, j));
            let face = unit(cross(a, b, c));
            if face.is_none() {
                degenerate += 1
            }
            let before = opposing;
            for k in 0..3 {
                let (u, v) = (t[k], t[(k + 1) % 3]);
                let (count, balance) = edges.entry((u.min(v), u.max(v))).or_insert((0, 0));
                *count += 1;
                *balance += if u < v { 1 } else { -1 };
                if let (Some(normals), Some(f)) = (&self.normals, face) {
                    let n = unit(triple(normals, u)).expect("validated normal");
                    if n[0] * f[0] + n[1] * f[1] + n[2] * f[2] < -1e-6 {
                        opposing += 1
                    }
                }
            }
            if opposing != before {
                triangles += 1;
                if examples.len() < 8 {
                    examples.push(i)
                }
            }
        }
        let (mut boundary, mut manifold, mut conflicts) = (0, 0, 0);
        for (count, balance) in edges.into_values() {
            match count {
                1 => boundary += 1,
                2 => conflicts += i32::from(balance != 0),
                _ => manifold += 1,
            }
        }
        let normals=self.normals.as_ref().map(|_|json!({"opposingCorners":opposing,"opposingTriangles":triangles,"examples":examples}));
        json!({"name":name,"vertices":self.positions.len()/3,"triangles":self.indices.len()/3,"degenerate":degenerate,
 "edges":{"boundary":boundary,"nonManifold":manifold,"windingConflicts":conflicts},"normals":normals})
    }
}

impl From<agentic3d_geometry::Mesh> for Asset {
    fn from(mesh: agentic3d_geometry::Mesh) -> Self {
        let flatten = |points: Vec<[f32; 3]>| points.into_iter().flatten().map(f64::from).collect();
        Self {
            positions: flatten(mesh.positions),
            normals: Some(flatten(mesh.normals)),
            indices: mesh.indices,
            reference: None,
        }
    }
}
