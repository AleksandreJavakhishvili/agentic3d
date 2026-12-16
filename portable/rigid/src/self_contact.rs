//! Sampled contact of non-adjacent triangles in a single indexed surface.
//! Work in mesh coordinates. Invertible part placement preserves intersection.
use crate::geometry::{cross, dot, sub, V};
use crate::mesh_packet::meshes;

use crate::triangle_tree::{build, edges, surface, Face, Node};

// Triangle SAT, including in-plane edge normals for coplanar triangles.
// Translate before projecting to reduce cancellation far from the origin.
pub(crate) mod sweep;
type Triangle = [V; 3];

fn axes(a: Triangle, b: Triangle, mut test: impl FnMut(V) -> bool) -> bool {
    let u = edges(a);
    let v = edges(b);
    let n = cross(u[0], u[1]);
    let m = cross(v[0], v[1]);
    test(n)
        && test(m)
        && u.iter().all(|&x| v.iter().all(|&y| test(cross(x, y))))
        && u.iter().all(|&x| test(cross(n, x)))
        && v.iter().all(|&x| test(cross(m, x)))
}

struct Projection {
    a: Triangle,
    b: Triangle,
    slack: f64,
}
impl Projection {
    fn new(a: Triangle, b: Triangle) -> Self {
        let origin = a[0];
        let a = a.map(|x| sub(x, origin));
        let b = b.map(|x| sub(x, origin));
        let extent = a
            .iter()
            .chain(&b)
            .flatten()
            .fold(0f64, |s, x| s.max(x.abs()));
        Self {
            a,
            b,
            slack: 64. * f64::EPSILON * extent,
        }
    }
    fn order(&self, axis: V) -> i8 {
        let interval = |points: Triangle| {
            let [x, y, z] = points.map(|p| dot(&axis, &p));
            (x.min(y).min(z), x.max(y).max(z))
        };
        let (l, r) = interval(self.a);
        let (s, t) = interval(self.b);
        let slack = self.slack * axis.iter().map(|x| x.abs()).sum::<f64>();
        if l > t + slack {
            1
        } else if s > r + slack {
            -1
        } else {
            0
        }
    }
}
fn touches(a: Triangle, b: Triangle) -> bool {
    let projection = Projection::new(a, b);
    axes(projection.a, projection.b, |axis| {
        projection.order(axis) == 0
    })
}

struct Query<'a> {
    faces: &'a [Face],
    nodes: &'a [Node],
}
impl Query<'_> {
    fn visit(
        &self,
        i: usize,
        j: usize,
        budget: &mut usize,
        test: &mut impl FnMut(&Face, &Face, &mut usize) -> Result<(), i32>,
    ) -> Result<(), i32> {
        let (a, b) = (&self.nodes[i], &self.nodes[j]);
        if !a.bounds.overlaps(b.bounds) {
            return Ok(());
        }
        if i == j {
            if let Some([x, y]) = a.children {
                self.visit(x, x, budget, test)?;
                self.visit(x, y, budget, test)?;
                return self.visit(y, y, budget, test);
            }
        } else if let Some([x, y]) = a.children {
            self.visit(x, j, budget, test)?;
            return self.visit(y, j, budget, test);
        } else if let Some([x, y]) = b.children {
            self.visit(i, x, budget, test)?;
            return self.visit(i, y, budget, test);
        }
        for k in a.start..a.end {
            let left = &self.faces[k];
            for right in &self.faces[if i == j { k + 1 } else { b.start }..b.end] {
                *budget = budget.checked_sub(1).ok_or(-2)?;
                if !left.bounds.overlaps(right.bounds)
                    || left.indices.iter().any(|v| right.indices.contains(v))
                {
                    continue;
                }
                test(left, right, budget)?;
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
    let (mut faces, collapsed) = surface(xyz, indices, false);
    let mut nodes = Vec::new();
    let root = build(&mut nodes, &mut faces, 0);
    let q = Query {
        faces: &faces,
        nodes: &nodes,
    };
    let mut count = 0;
    let mut first: Option<(usize, usize)> = None;
    q.visit(root, root, &mut 20_000_000, &mut |left, right, _| {
        if touches(left.points(xyz), right.points(xyz)) {
            count += 1;
            let pair = (left.id.min(right.id), left.id.max(right.id));
            first = Some(first.map_or(pair, |old| old.min(pair)));
        }
        Ok(())
    })?;
    let (a, b) = first.map_or((-1., -1.), |(a, b)| (a as f64, b as f64));
    Ok([count as f64, a, b, collapsed as f64])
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
