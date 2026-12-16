//! Sampled contact of non-adjacent triangles in a single indexed surface.
//! Work in mesh coordinates. Invertible part placement preserves intersection.
use crate::geometry::{cross, dot, norm2, sub, vec3, V};
use crate::mesh_packet::meshes;

#[derive(Clone, Copy)]
struct Bounds {
    lo: V,
    hi: V,
}
impl Bounds {
    fn empty() -> Self {
        Self {
            lo: [f64::INFINITY; 3],
            hi: [f64::NEG_INFINITY; 3],
        }
    }
    fn include(&mut self, p: V) {
        for (k, x) in p.into_iter().enumerate() {
            self.lo[k] = self.lo[k].min(x);
            self.hi[k] = self.hi[k].max(x);
        }
    }
    fn overlaps(self, b: Self) -> bool {
        (0..3).all(|k| self.lo[k] <= b.hi[k] && b.lo[k] <= self.hi[k])
    }
}

struct Face {
    id: usize,
    indices: [usize; 3],
    bounds: Bounds,
}
impl Face {
    fn points(&self, xyz: &[f64]) -> [V; 3] {
        self.indices.map(|i| vec3(&xyz[3 * i..]))
    }
}
fn edges([a, b, c]: [V; 3]) -> [V; 3] {
    [sub(b, a), sub(c, b), sub(a, c)]
}

// Triangle SAT, including in-plane edge normals for coplanar triangles.
// Translate before projecting to reduce cancellation far from the origin.
fn touches(a: [V; 3], b: [V; 3]) -> bool {
    let origin = a[0];
    let a = a.map(|x| sub(x, origin));
    let b = b.map(|x| sub(x, origin));
    let u = edges(a);
    let v = edges(b);
    let n = cross(u[0], u[1]);
    let m = cross(v[0], v[1]);
    // Near coplanarity the signed projections can cancel almost completely.
    // Bound dot-product roundoff before cancellation, in the translated frame.
    let extent = a
        .iter()
        .chain(&b)
        .flatten()
        .fold(0f64, |s, x| s.max(x.abs()));
    let overlaps = |axis: V| {
        let interval = |points: [V; 3]| {
            let [x, y, z] = points.map(|p| dot(&axis, &p));
            (x.min(y).min(z), x.max(y).max(z))
        };
        let (l, r) = interval(a);
        let (s, t) = interval(b);
        let slack = 64. * f64::EPSILON * extent * axis.iter().map(|x| x.abs()).sum::<f64>();
        l <= t + slack && s <= r + slack
    };
    overlaps(n)
        && overlaps(m)
        && u.iter().all(|&x| v.iter().all(|&y| overlaps(cross(x, y))))
        && u.iter().all(|&x| overlaps(cross(n, x)))
        && v.iter().all(|&y| overlaps(cross(m, y)))
}

// Median splits give bounded recursion even for many concentric faces.
// Children occupy consecutive ranges in the reordered face buffer.
struct Node {
    bounds: Bounds,
    start: usize,
    end: usize,
    children: Option<[usize; 2]>,
}
fn build(nodes: &mut Vec<Node>, faces: &mut [Face], start: usize) -> usize {
    let mut bounds = Bounds::empty();
    for f in faces.iter() {
        bounds.include(f.bounds.lo);
        bounds.include(f.bounds.hi)
    }
    let children = if faces.len() > 8 {
        let span = sub(bounds.hi, bounds.lo);
        let k = (0..3).max_by(|&a, &b| span[a].total_cmp(&span[b])).unwrap();
        let mid = faces.len() / 2;
        let center = |f: &Face| f.bounds.lo[k] + f.bounds.hi[k];
        faces.select_nth_unstable_by(mid, |a, b| {
            center(a).total_cmp(&center(b)).then(a.id.cmp(&b.id))
        });
        let (left, right) = faces.split_at_mut(mid);
        Some([build(nodes, left, start), build(nodes, right, start + mid)])
    } else {
        None
    };
    nodes.push(Node {
        bounds,
        start,
        end: start + faces.len(),
        children,
    });
    nodes.len() - 1
}

struct Query<'a> {
    xyz: &'a [f64],
    faces: &'a [Face],
    nodes: &'a [Node],
    budget: usize,
    count: usize,
    first: Option<(usize, usize)>,
}
impl Query<'_> {
    fn visit(&mut self, i: usize, j: usize) -> Result<(), i32> {
        let (a, b) = (&self.nodes[i], &self.nodes[j]);
        if !a.bounds.overlaps(b.bounds) {
            return Ok(());
        }
        if i == j {
            if let Some([x, y]) = a.children {
                self.visit(x, x)?;
                self.visit(x, y)?;
                return self.visit(y, y);
            }
        } else if let Some([x, y]) = a.children {
            self.visit(x, j)?;
            return self.visit(y, j);
        } else if let Some([x, y]) = b.children {
            self.visit(i, x)?;
            return self.visit(i, y);
        }
        for k in a.start..a.end {
            let left = &self.faces[k];
            for right in &self.faces[if i == j { k + 1 } else { b.start }..b.end] {
                self.budget = self.budget.checked_sub(1).ok_or(-2)?;
                if !left.bounds.overlaps(right.bounds)
                    || left.indices.iter().any(|v| right.indices.contains(v))
                {
                    continue;
                }
                if touches(left.points(self.xyz), right.points(self.xyz)) {
                    self.count += 1;
                    let pair = (left.id.min(right.id), left.id.max(right.id));
                    self.first = Some(self.first.map_or(pair, |old| old.min(pair)));
                }
            }
        }
        Ok(())
    }
}

// Four result slots followed by one mesh_packet record. Count collapsed
// faces separately since they cannot supply a triangle separating plane.
fn check(mut input: &[f64]) -> Result<[f64; 4], i32> {
    let data = meshes(&mut input, 1).ok_or(-1)?;
    let (xyz, indices) = data[0];
    if !input.is_empty()
        || indices.is_empty()
        || indices.len() > 600_000
        || xyz.iter().any(|x| x.abs() > 1e30)
    {
        return Err(-1);
    }
    let mut faces = Vec::with_capacity(indices.len() / 3);
    let mut collapsed = 0;
    for (id, idx) in indices.chunks_exact(3).enumerate() {
        let mut face = Face {
            id,
            indices: std::array::from_fn(|i| idx[i] as usize),
            bounds: Bounds::empty(),
        };
        let points = face.points(xyz);
        let [u, v, _] = edges(points);
        if norm2(cross(u, v)) == 0. {
            collapsed += 1;
            continue;
        }
        for p in points {
            face.bounds.include(p)
        }
        faces.push(face)
    }
    let mut nodes = Vec::new();
    let root = build(&mut nodes, &mut faces, 0);
    let mut q = Query {
        xyz,
        faces: &faces,
        nodes: &nodes,
        count: 0,
        first: None,
        budget: 20_000_000,
    };
    q.visit(root, root)?;
    let (a, b) = q.first.map_or((-1., -1.), |(a, b)| (a as f64, b as f64));
    Ok([q.count as f64, a, b, collapsed as f64])
}
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() < 6 {
        return -1;
    }
    match check(&p[4..]) {
        Ok(stats) => {
            p[..4].copy_from_slice(&stats);
            0
        }
        Err(code) => code,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tree_counts_match_exhaustive_pairs_after_reordering() {
        let mut seed = 1234u32;
        let mut coordinate = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed as f64 / u32::MAX as f64
        };
        for n in [1, 8, 9, 19, 115] {
            let mut triangles = Vec::new();
            let mut data = vec![(9 * n) as f64, (3 * n) as f64];
            for i in 0..n {
                let mut triangle = [[0.; 3]; 3];
                for p in &mut triangle {
                    *p = [
                        coordinate() + 0.25 * (i % 7) as f64,
                        coordinate(),
                        coordinate(),
                    ];
                    data.extend_from_slice(p)
                }
                triangles.push(triangle)
            }
            data.extend((0..3 * n).map(|i| i as f64));
            let mut expected = [0., -1., -1., 0.];
            for i in 0..n {
                for j in i + 1..n {
                    if touches(triangles[i], triangles[j]) {
                        if expected[0] == 0. {
                            expected[1] = i as f64;
                            expected[2] = j as f64
                        }
                        expected[0] += 1.;
                    }
                }
            }
            assert_eq!(check(&data), Ok(expected));
        }
    }

    #[test]
    fn malformed_mesh_leaves_output_untouched() {
        let mut p = [7., 8., 9., 10., 3., 3., 0., 0., 0., 0., 0., 1.];
        let original = p;
        assert_eq!(run(&mut p), -1);
        assert_eq!(p, original);
    }
}
