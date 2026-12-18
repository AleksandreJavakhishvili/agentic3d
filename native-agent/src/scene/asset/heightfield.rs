//! Closed height grids with the triangle order used by src/modeling.ts.
use crate::scene::{crease, present, projection::fill_normals, Geometry};
use serde::Deserialize;

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Diagonal {
    #[default]
    Rising,
    Falling,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::scene) struct Heightfield {
    heights: Vec<Vec<f64>>,
    #[serde(default)]
    diagonal: Diagonal,
    #[serde(default, deserialize_with = "present")]
    crease_angle: Option<f64>,
}

impl Heightfield {
    pub(in crate::scene) fn geometry(&self) -> Result<Geometry, String> {
        let rows = self.heights.len();
        let cols = self.heights.first().map_or(0, Vec::len);
        if !(2..=128).contains(&rows)
            || !(2..=128).contains(&cols)
            || self.heights.iter().any(|row| row.len() != cols)
        {
            return Err("Expected a rectangular heightfield with 2..128 rows and columns".into());
        }
        if self
            .crease_angle
            .is_some_and(|a| !(0.0..=180.).contains(&a))
        {
            return Err("Expected creaseAngle between 0 and 180 degrees".into());
        }

        let perimeter = 2 * (cols + rows - 2);
        let mut source = Vec::with_capacity(rows * cols + perimeter + 1);
        let mut indices = Vec::with_capacity(6 * (rows - 1) * (cols - 1) + 9 * perimeter);
        for (y, row) in self.heights.iter().enumerate() {
            for (x, &z) in row.iter().enumerate() {
                if !(0.0001..=1.).contains(&z) {
                    return Err(format!("Height at ({x}, {y}) must be in [0.0001, 1]"));
                }
                let d = source.len() as u32;
                source.push([
                    x as f64 / (cols - 1) as f64,
                    y as f64 / (rows - 1) as f64,
                    z,
                ]);
                if x > 0 && y > 0 {
                    let b = d - cols as u32;
                    let (a, c) = (b - 1, d - 1);
                    indices.extend(match self.diagonal {
                        Diagonal::Rising => [a, b, d, a, d, c],
                        Diagonal::Falling => [a, b, c, b, d, c],
                    });
                }
            }
        }

        // Walk counterclockwise, sharing every wall edge with the top and base.
        let mut rim = Vec::with_capacity(perimeter);
        rim.extend(0..cols);
        rim.extend((1..rows).map(|y| (y + 1) * cols - 1));
        rim.extend((0..cols - 1).rev().map(|x| (rows - 1) * cols + x));
        rim.extend((1..rows - 1).rev().map(|y| y * cols));
        let base = source.len();
        for &i in &rim {
            let [x, y, _] = source[i];
            source.push([x, y, 0.]);
        }
        let center = source.len() as u32;
        source.push([0.5, 0.5, 0.]);
        for (i, &a) in rim.iter().enumerate() {
            let j = (i + 1) % rim.len();
            let (a, b) = (a as u32, rim[j] as u32);
            let (u, v) = ((base + i) as u32, (base + j) as u32);
            indices.extend([a, u, v, a, v, b, center, v, u]);
        }

        // Heights are fractions of part height, independent of the current peak.
        let mut mesh = Geometry {
            positions: source.iter().map(|p| p.map(|v| (v - 0.5) as f32)).collect(),
            normals: Vec::new(),
            indices,
        };
        if let Some(angle) = self.crease_angle {
            return crease::split(mesh, &source, [1.; 3], angle);
        }
        fill_normals(&mut mesh);
        Ok(mesh)
    }
}

#[cfg(test)]
mod tests {
    use crate::scene::{counts, generators::Profile, normalize, tests::scene, Geometry};
    use serde_json::{json, Value};
    use std::collections::BTreeSet;

    fn generate(shape: Value) -> Result<Geometry, String> {
        serde_json::from_value::<Profile>(shape)
            .map_err(|e| e.to_string())?
            .geometry()
    }

    #[test]
    fn inline_and_saved_grids_preserve_the_height_scale() {
        let mut s = scene();
        s["parts"]["base"]["shape"] = json!("procedural");
        s["parts"]["base"]["asset"] = json!("grid");
        s["shapes"] = json!({"grid":{"kind":"heightfield","heights":[[0.75,0.25],[0.25,0.5]]}});
        let inline = generate(s["shapes"]["grid"].clone()).unwrap();
        assert_eq!(inline.indices[..6], [0, 1, 3, 0, 3, 2]);
        assert_eq!(inline.positions[0], [-0.5, -0.5, 0.25]);
        assert_eq!(inline.positions[3], [0.5, 0.5, 0.]);
        assert_eq!(inline.positions[8], [0., 0., -0.5]);
        normalize(&mut s).unwrap();
        assert_eq!(s["shapes"]["grid"]["diagonal"], "rising");
        assert_eq!(counts(&s.to_string()).unwrap(), (1, 14));
    }

    #[test]
    fn rectangular_grid_closes_every_edge_in_opposite_directions() {
        for (diagonal, first) in [
            ("rising", [0, 1, 3, 0, 3, 2]),
            ("falling", [0, 1, 2, 1, 3, 2]),
        ] {
            let mesh = generate(json!({
                "kind":"heightfield", "diagonal":diagonal,
                "heights":[[1,0.25],[0.5,0.75],[0.0001,1]]
            }))
            .unwrap();
            assert_eq!(mesh.indices[..6], first);
            assert_eq!(mesh.positions.len(), 13);
            assert_eq!(mesh.indices.len(), 22 * 3);
            assert_eq!(mesh.normals[12], [0., 0., -1.]);
            let mut edges = BTreeSet::new();
            for t in mesh.indices.chunks_exact(3) {
                for i in 0..3 {
                    assert!(edges.insert((t[i], t[(i + 1) % 3])));
                }
            }
            assert!(edges
                .iter()
                .all(|&(a, b)| a != b && edges.contains(&(b, a))));
        }
    }

    #[test]
    fn zero_crease_separates_top_from_walls_and_base() {
        let mesh = generate(json!({
            "kind":"heightfield","heights":[[0.5,0.5],[0.5,0.5]],"creaseAngle":0
        }))
        .unwrap();
        assert_eq!(mesh.positions.len(), mesh.indices.len());
        assert_eq!(mesh.normals[0], [0., 0., 1.]);
        assert_eq!(mesh.normals[mesh.indices[6] as usize], [0., -1., 0.]);
        assert_eq!(mesh.normals[mesh.indices[12] as usize], [0., 0., -1.]);
    }

    #[test]
    fn rejects_invalid_samples_dimensions_and_options() {
        for heights in [
            json!([]),
            json!([[1, 1]]),
            json!([[1], [1]]),
            json!([[1, 1], [1, 1, 1]]),
            json!([[1, 1], [0, 1]]),
            json!([[1, 1], [1, 1.01]]),
            json!(vec![[1, 1]; 129]),
        ] {
            assert!(generate(json!({"kind":"heightfield","heights":heights})).is_err());
        }
        for (key, value) in [
            ("diagonal", json!("other")),
            ("creaseAngle", json!(null)),
            ("creaseAngle", json!(181)),
            ("unknown", json!(1)),
        ] {
            let mut shape = json!({"kind":"heightfield","heights":[[1,1],[1,1]]});
            shape[key] = value;
            assert!(generate(shape).is_err());
        }
    }
}
