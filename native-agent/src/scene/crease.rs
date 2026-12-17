//! Source-space smoothing groups, in the corner order used by src/mesh.ts.
use super::{
    asset::{cross, unit},
    dot, Geometry, Vector,
};
use std::collections::HashMap;

fn next(i: usize) -> usize {
    if i % 3 == 2 {
        i - 2
    } else {
        i + 1
    }
}

fn root(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

fn corner_fans(indices: &[u32], directions: &[Vector], angle: f64) -> Vec<usize> {
    let mut parent: Vec<_> = (0..indices.len()).collect();
    if angle <= 0. {
        return parent;
    }

    // Wait for all uses before joining. A third face makes the edge non-manifold.
    let mut edges = HashMap::new();
    for (i, &a) in indices.iter().enumerate() {
        let b = indices[next(i)];
        let (_, second, uses) = edges.entry((a.min(b), a.max(b))).or_insert((i, i, 0));
        *second = i;
        *uses += 1;
    }

    let threshold = angle.to_radians().cos();
    for (a, b, uses) in edges.into_values() {
        if uses != 2 || indices[a] == indices[b] {
            continue;
        }
        if dot(directions[a / 3], directions[b / 3]) + 1e-12 < threshold {
            continue;
        }
        for (i, j) in [(a, next(b)), (next(a), b)] {
            let from = root(&mut parent, i);
            parent[from] = root(&mut parent, j);
        }
    }
    parent
}

pub(super) fn split(
    mut mesh: Geometry,
    source: &[[f64; 3]],
    extent: [f64; 3],
    angle: f64,
) -> Result<Geometry, String> {
    if source.len() != mesh.positions.len() || !mesh.indices.len().is_multiple_of(3) {
        return Err("Expected matching source positions and triangle triples".into());
    }
    let mut faces = Vec::with_capacity(mesh.indices.len() / 3);
    let mut directions = Vec::with_capacity(mesh.indices.len() / 3);
    for triangle in mesh.indices.chunks_exact(3) {
        let point = |i: u32| {
            source
                .get(i as usize)
                .copied()
                .ok_or("Vertex index out of range")
        };
        let face = cross(
            point(triangle[0])?,
            point(triangle[1])?,
            point(triangle[2])?,
        );
        directions.push(unit(face).ok_or("Cannot shade a zero-area triangle")?);
        faces.push(face);
    }
    let mut parent = corner_fans(&mesh.indices, &directions, angle);
    let mut group = vec![None; parent.len()];
    let mut used = vec![false; source.len()];
    let mut sums = vec![[0.; 3]; source.len()];

    // The first fan keeps the source index. Append later fans in corner order.
    for (i, index) in mesh.indices.iter_mut().enumerate() {
        let vertex = *index as usize;
        let fan = root(&mut parent, i);
        let out = *group[fan].get_or_insert_with(|| {
            if used[vertex] {
                mesh.positions.push(mesh.positions[vertex]);
                sums.push([0.; 3]);
                sums.len() - 1
            } else {
                used[vertex] = true;
                vertex
            }
        });
        *index = out as u32;
        for k in 0..3 {
            sums[out][k] += faces[i / 3][k];
        }
    }

    if sums.len() > 100_000 {
        return Err("Too many mesh vertices".into());
    }
    mesh.normals.clear();
    // Inverse transpose of position normalization. Flat axes only translate.
    let scale = extent.map(|x| if x == 0. { 1. } else { x });
    for (i, sum) in sums.into_iter().enumerate() {
        if i < used.len() && !used[i] {
            mesh.normals.push([0., 0., 1.]);
            continue;
        }
        let normal =
            unit(sum).ok_or("Face normals cancel. Check winding or use a smaller crease angle.")?;
        let transformed =
            unit(std::array::from_fn(|k| normal[k] * scale[k])).ok_or("Normal underflow")?;
        mesh.normals.push(transformed.map(|x| x as f32));
    }
    Ok(mesh)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shade(source: &[Vector], indices: &[u32], angle: f64) -> Result<Geometry, String> {
        let min: Vector =
            std::array::from_fn(|k| source.iter().map(|p| p[k]).fold(f64::INFINITY, f64::min));
        let extent: Vector = std::array::from_fn(|k| {
            source
                .iter()
                .map(|p| p[k])
                .fold(f64::NEG_INFINITY, f64::max)
                - min[k]
        });
        let positions = source
            .iter()
            .map(|p| {
                std::array::from_fn(|k| {
                    if extent[k] == 0. {
                        0.
                    } else {
                        ((p[k] - min[k]) / extent[k] - 0.5) as f32
                    }
                })
            })
            .collect();
        split(
            Geometry {
                positions,
                indices: indices.to_vec(),
                normals: vec![],
            },
            source,
            extent,
            angle,
        )
    }

    const QUAD: [Vector; 4] = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [1., 1., 0.]];

    #[test]
    fn source_angle_and_area_weighting_precede_inverse_transpose() {
        // 45 degrees in source space, about 76 degrees after normalization.
        let points = [[0., 0., 0.], [1., 0., 0.], [0., 3., 0.], [0., -1., 1.]];
        let indices = [0, 1, 2, 1, 0, 3];
        let smooth = shade(&points, &indices, 45.).unwrap();
        assert_eq!(smooth.indices, indices);
        let s = std::f32::consts::FRAC_1_SQRT_2;
        assert_eq!(smooth.normals[..3], [[0., s, s], [0., s, s], [0., 0., 1.]]);
        let sharp = shade(&points, &indices, 44.).unwrap();
        assert_eq!(sharp.indices, [0, 1, 2, 4, 5, 3]);
        assert_eq!(sharp.positions[4], [0.5, -0.25, -0.5]);
        assert_eq!(sharp.positions[5], sharp.positions[0]);
        assert_eq!(
            sharp.normals[4],
            [0., (4. / 17f64.sqrt()) as f32, (1. / 17f64.sqrt()) as f32]
        );
    }

    #[test]
    fn zero_angle_splits_coplanar_faces_and_preserves_unused_bounds() {
        let mut points = QUAD.to_vec();
        points.push([2., 2., 0.]);
        let indices = [0, 1, 2, 2, 1, 3];
        let flat = shade(&points, &indices, 0.).unwrap();
        assert_eq!(flat.indices, [0, 1, 2, 5, 6, 3]);
        assert_eq!(flat.positions[4], [0.5, 0.5, 0.]);
        assert_eq!(flat.normals, [[0., 0., 1.]; 7]);
        assert_eq!(shade(&points, &indices, 1.).unwrap().indices, indices);
    }

    #[test]
    fn disconnected_coincident_edges_winding_conflicts_and_third_uses_stay_split() {
        let mut points = QUAD.to_vec();
        points.push(QUAD[1]);
        let seam = shade(&points, &[0, 1, 2, 2, 4, 3], 180.).unwrap();
        assert_eq!(seam.indices, [0, 1, 2, 5, 4, 3]);

        let conflict = shade(&QUAD, &[0, 1, 2, 1, 2, 3], 180.).unwrap();
        assert_eq!(conflict.indices, [0, 1, 2, 4, 5, 3]);

        points[4] = [0., 0., 1.];
        let third = shade(&points, &[0, 1, 2, 2, 1, 3, 1, 2, 4], 180.).unwrap();
        assert_eq!(third.indices, [0, 1, 2, 5, 6, 3, 7, 8, 4]);
    }

    #[test]
    fn adjacent_smooth_edges_connect_a_fan_transitively() {
        let points = [
            [0., 0., 0.],
            [1., 0., 0.],
            [0., 1., 0.],
            [-1., 0., 1.],
            [0., -1., 2.],
        ];
        let indices = [0, 1, 2, 0, 2, 3, 0, 3, 4];
        // The first and last normals differ by more than 60 degrees.
        let mesh = shade(&points, &indices, 60.).unwrap();
        assert_eq!(mesh.indices, indices);
    }

    #[test]
    fn rejects_degenerate_and_cancelling_faces() {
        assert_eq!(
            shade(&QUAD, &[0, 1, 1], 90.).err().unwrap(),
            "Cannot shade a zero-area triangle"
        );
        assert!(shade(&QUAD, &[0, 1, 2, 2, 1, 0], 180.)
            .err()
            .unwrap()
            .contains("Face normals cancel"));
    }
}
