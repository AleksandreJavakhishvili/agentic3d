use std::collections::HashMap;

type Point = [f64; 3];
const WELD_MM: f64 = 1e-6;

#[derive(Debug)]
pub(super) struct Shell {
    pub points: Vec<[f64; 3]>,
    pub faces: Vec<[usize; 3]>,
}

fn sub(a: Point, b: Point) -> Point {
    std::array::from_fn(|i| a[i] - b[i])
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross([x, y, z]: Point, [u, v, w]: Point) -> Point {
    [y * w - z * v, z * u - x * w, x * v - y * u]
}

#[derive(Default)]
struct Welder {
    points: Vec<Point>,
    cells: HashMap<[i64; 3], Vec<usize>>,
}

impl Welder {
    fn insert(&mut self, p: Point) -> usize {
        // A seam can straddle a cell boundary. Keep the original coordinates.
        let cell = p.map(|x| (x / WELD_MM).floor() as i64);
        let [x, y, z] = cell;
        let range = |v: i64| v.saturating_sub(1)..=v.saturating_add(1);
        for i in range(x) {
            for j in range(y) {
                for k in range(z) {
                    if let Some(ids) = self.cells.get(&[i, j, k]) {
                        for &id in ids {
                            let d = sub(p, self.points[id]);
                            if dot(d, d) <= WELD_MM * WELD_MM {
                                return id;
                            }
                        }
                    }
                }
            }
        }
        let id = self.points.len();
        self.points.push(p);
        self.cells.entry(cell).or_default().push(id);
        id
    }
}

// Slot i crosses the edge from corner i to corner (i+1)%3.
#[derive(Clone, Copy)]
struct Neighbor {
    face: usize,
    same_direction: bool,
}

fn adjacency(faces: &[[usize; 3]], vertex_count: usize) -> Result<Vec<[Neighbor; 3]>, String> {
    let missing = Neighbor {
        face: usize::MAX,
        same_direction: false,
    };
    let mut neighbors = vec![[missing; 3]; faces.len()];
    let mut edges = HashMap::new();
    let mut incident = vec![(0, 0usize); vertex_count];
    for (f, face) in faces.iter().enumerate() {
        for i in 0..3 {
            let (a, b) = (face[i], face[(i + 1) % 3]);
            incident[a].0 = f;
            incident[a].1 += 1;
            let key = (a.min(b), a.max(b));
            let (g, j) = *edges.entry(key).or_insert((f, i));
            if f == g {
                continue;
            }
            if neighbors[g][j].face != usize::MAX {
                return Err(format!("Non-manifold edge {key:?}"));
            }
            let same_direction = faces[g][j] == a;
            neighbors[f][i] = Neighbor {
                face: g,
                same_direction,
            };
            neighbors[g][j] = Neighbor {
                face: f,
                same_direction,
            };
        }
    }
    if neighbors.iter().flatten().any(|n| n.face == usize::MAX) {
        return Err("Open shell: unpaired edge".into());
    }

    // Paired edges can still meet at a pinch. Each vertex must have one
    // cycle containing all its incident triangles.
    for (v, (start, count)) in incident.into_iter().enumerate() {
        let (mut prev, mut f) = (usize::MAX, start);
        for step in 1..=count {
            let i = faces[f].iter().position(|&a| a == v).unwrap();
            let a = neighbors[f][i].face;
            let b = neighbors[f][(i + 2) % 3].face;
            if a == b {
                return Err("Duplicate shell triangle".into());
            }
            (prev, f) = (f, if a == prev { b } else { a });
            if (f == start) != (step == count) {
                return Err(format!("Non-manifold vertex {v}"));
            }
        }
    }
    Ok(neighbors)
}

impl Shell {
    fn orient_outward(&mut self) -> Result<(), String> {
        // Use a local origin for small parts far from world zero.
        let origin = self.points[0];
        let mut volume = 0.;
        let mut magnitude = 0.;
        for face in &self.faces {
            let [a, b, c] = face.map(|i| sub(self.points[i], origin));
            let term = dot(a, cross(b, c));
            volume += term;
            magnitude += term.abs();
        }
        if !volume.is_finite() || volume.abs() <= 32. * f64::EPSILON * magnitude {
            return Err("Shell has zero or indeterminate volume".into());
        }
        if volume < 0. {
            for face in &mut self.faces {
                face.swap(1, 2);
            }
        }
        Ok(())
    }
}

pub(super) fn shells(points: &[[f64; 3]], indices: &[u32]) -> Result<Vec<Shell>, String> {
    if indices.len() % 3 != 0 {
        return Err("Incomplete triangle".into());
    }
    let mut weld = Welder::default();
    let mut ids = vec![None; points.len()];
    let mut faces = Vec::with_capacity(indices.len() / 3);
    for tri in indices.chunks_exact(3) {
        let mut face = [0; 3];
        for (slot, &index) in face.iter_mut().zip(tri) {
            let i = index as usize;
            let &p = points
                .get(i)
                .ok_or_else(|| format!("Invalid vertex index {i}"))?;
            if !p.iter().all(|x| x.is_finite()) {
                return Err(format!("Non-finite vertex {i}"));
            }
            *slot = *ids[i].get_or_insert_with(|| weld.insert(p));
        }
        // At a pole one half of a triangulated quad may collapse.
        let [a, b, c] = face;
        if a == b || b == c || c == a {
            continue;
        }
        let [p, q, r] = face.map(|i| weld.points[i]);
        let normal = cross(sub(q, p), sub(r, p));
        if normal == [0.; 3] || !normal.iter().all(|x| x.is_finite()) {
            return Err("Degenerate shell triangle".into());
        }
        faces.push(face);
    }
    if faces.is_empty() {
        return Err("No shell triangles".into());
    }
    let neighbors = adjacency(&faces, weld.points.len())?;
    let mut flips = vec![None; faces.len()];
    // The vertex cycle check guarantees components share no vertices.
    let mut local = vec![None; weld.points.len()];
    let mut result = Vec::new();
    for seed in 0..faces.len() {
        if flips[seed].is_some() {
            continue;
        }
        let mut shell = Shell {
            points: Vec::new(),
            faces: Vec::new(),
        };
        flips[seed] = Some(false);
        let mut stack = vec![seed];
        while let Some(f) = stack.pop() {
            let flip = flips[f].unwrap();
            let mut face = faces[f].map(|i| {
                *local[i].get_or_insert_with(|| {
                    shell.points.push(weld.points[i]);
                    shell.points.len() - 1
                })
            });
            if flip {
                face.swap(1, 2);
            }
            shell.faces.push(face);
            for n in neighbors[f] {
                let required = flip ^ n.same_direction;
                match flips[n.face] {
                    Some(value) if value != required => return Err("Non-orientable shell".into()),
                    Some(_) => (),
                    None => {
                        flips[n.face] = Some(required);
                        stack.push(n.face);
                    }
                }
            }
        }
        shell.orient_outward()?;
        result.push(shell);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TET: [Point; 4] = [[0.; 3], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
    // Inward first face, mixed winding elsewhere.
    const TRI: [u32; 12] = [0, 1, 2, 0, 1, 3, 1, 2, 3, 2, 0, 3];

    fn check_tetrahedron(shell: &Shell) {
        assert_eq!((shell.points.len(), shell.faces.len()), (4, 4));
        for face in &shell.faces {
            let [a, b, c] = face.map(|i| shell.points[i]);
            let opposite = (0..4).find(|i| !face.contains(i)).unwrap();
            let normal = cross(sub(b, a), sub(c, a));
            assert!(dot(normal, sub(shell.points[opposite], a)) < 0.);
        }
    }

    #[test]
    fn splits_and_orients_each_component_in_local_indices() {
        let mut points = TET.to_vec();
        points.extend(TET.map(|p| p.map(|x| 1e9 - x)));
        let mut indices = TRI.to_vec();
        indices.extend(TRI.map(|i| i + 4));
        let parts = shells(&points, &indices).unwrap();
        assert_eq!(parts.len(), 2);
        for part in &parts {
            check_tetrahedron(part);
        }
    }

    #[test]
    fn welds_across_cells_and_drops_collapsed_pole_faces() {
        let mut points = TRI.map(|i| TET[i as usize]).to_vec();
        points[3][0] = -0.25 * WELD_MM;
        points.push([0., 0., 1. + 0.2 * WELD_MM]);
        let mut indices: Vec<u32> = (0..12).collect();
        indices.extend([4, 5, 12, 5, 5, 3]);
        let parts = shells(&points, &indices).unwrap();
        assert_eq!(parts.len(), 1);
        check_tetrahedron(&parts[0]);
        points[3][0] = -1.1 * WELD_MM;
        assert!(shells(&points, &indices).is_err());
    }

    #[test]
    fn rejects_open_and_overused_edges() {
        assert!(shells(&TET, &TRI[..9]).unwrap_err().contains("Open"));
        let mut indices = TRI.to_vec();
        indices.extend([0, 2, 1]);
        assert!(shells(&TET, &indices)
            .unwrap_err()
            .contains("Non-manifold edge"));
    }

    #[test]
    fn rejects_pinched_vertex_even_with_paired_edges() {
        let mut points = TET.to_vec();
        points.extend(TET.map(|p| p.map(|x| -x)));
        let mut indices = TRI.to_vec();
        indices.extend(TRI.map(|i| i + 4));
        assert!(shells(&points, &indices)
            .unwrap_err()
            .contains("Non-manifold vertex"));
    }

    #[test]
    fn rejects_non_orientable_surface() {
        // Six-vertex triangulation of the projective plane.
        let points = [0., 1., 2., 3., 4., 5.].map(|x| [x, x * x, x * x * x]);
        let indices = [
            0, 1, 2, 0, 1, 3, 0, 2, 4, 0, 3, 5, 0, 4, 5, 1, 2, 5, 1, 3, 4, 1, 4, 5, 2, 3, 4, 2, 3,
            5,
        ];
        assert!(shells(&points, &indices)
            .unwrap_err()
            .contains("Non-orientable"));
    }

    #[test]
    fn rejects_invalid_and_flat_meshes() {
        for bad in [
            &[][..],
            &[0, 1],
            &[0, 1, 4],
            &[0, 0, 1],
            &[0, 1, 2, 2, 1, 0],
        ] {
            assert!(shells(&TET, bad).is_err());
        }
        let mut points = TET;
        for p in [
            [f64::NAN; 3],
            [f64::INFINITY; 3],
            [2., 0., 0.],
            [1., 1., 0.],
        ] {
            points[3] = p;
            assert!(shells(&points, &TRI).is_err());
        }
    }
}
