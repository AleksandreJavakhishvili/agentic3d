//! Unsigned distance between pairs of triangle surfaces at one world pose.
//! Packet: pair count, mesh/instance counts, index pairs, meshes, instances.
//! Each result is [distance, first face, second face, first xyz, second xyz].
use crate::geometry::{add, cross, dot, norm2, sub, V};
use crate::mesh_packet::{integer, meshes, take, transform};
use crate::triangle_tree::{build, surface, Bounds, Face, Node};

pub(crate) struct Tree {
    xyz: Vec<f64>,
    faces: Vec<Face>,
    nodes: Vec<Node>,
}
fn lower(a: Bounds, b: Bounds) -> f64 {
    norm2(std::array::from_fn(|k| {
        (a.lo[k] - b.hi[k]).max(b.lo[k] - a.hi[k]).max(0.)
    }))
}

struct Best {
    sq: f64,
    result: [f64; 9],
}
impl Best {
    fn record(&mut self, p: V, q: V, i: usize, j: usize) {
        let sq = norm2(sub(p, q));
        if sq < self.sq {
            self.sq = sq;
            self.result = [0., i as f64, j as f64, p[0], p[1], p[2], q[0], q[1], q[2]];
        }
    }
    // Interior face projections, segment/face crossings and point/edge
    // minima (including endpoints). Run both ways for each face pair.
    fn project(&mut self, a: [V; 3], b: [V; 3], i: usize, j: usize, reverse: bool) {
        let n = cross(sub(b[1], b[0]), sub(b[2], b[0]));
        let normal_sq = norm2(n);
        let inside =
            |p: V| (0..3).all(|k| dot(&n, &cross(sub(b[(k + 1) % 3], b[k]), sub(p, b[k]))) >= 0.);
        for k in 0..3 {
            let p = a[k];
            let end = a[(k + 1) % 3];
            let h = dot(&n, &sub(p, b[0]));
            let g = dot(&n, &sub(end, b[0]));
            if h * g < 0. {
                let hit = add(p, sub(end, p), h / (h - g));
                if inside(hit) {
                    self.record(hit, hit, i, j);
                    return;
                }
            }
            let mut consider = |q| {
                if reverse {
                    self.record(q, p, i, j)
                } else {
                    self.record(p, q, i, j)
                }
            };
            if normal_sq > 0. {
                let q = add(p, n, -h / normal_sq);
                if inside(q) {
                    consider(q)
                }
            }
            for l in 0..3 {
                let d = sub(b[(l + 1) % 3], b[l]);
                let t = if norm2(d) > 0. {
                    (dot(&sub(p, b[l]), &d) / norm2(d)).clamp(0., 1.)
                } else {
                    0.
                };
                consider(add(b[l], d, t));
            }
        }
    }
    fn measure(&mut self, a: [V; 3], b: [V; 3], i: usize, j: usize) {
        self.project(a, b, i, j, false);
        self.project(b, a, i, j, true);
        // Closest points in both edge interiors. Cross products avoid
        // subtracting nearly equal squared lengths for parallel edges.
        for k in 0..3 {
            let u = sub(a[(k + 1) % 3], a[k]);
            for l in 0..3 {
                let v = sub(b[(l + 1) % 3], b[l]);
                let n = cross(u, v);
                let den = norm2(n);
                if den == 0. {
                    continue;
                }
                let r = sub(b[l], a[k]);
                let s = dot(&cross(r, v), &n) / den;
                let t = dot(&cross(r, u), &n) / den;
                if (0.0..=1.).contains(&s) && (0.0..=1.).contains(&t) {
                    self.record(add(a[k], u, s), add(b[l], v, t), i, j)
                }
            }
        }
    }
    fn visit(&mut self, a: &Tree, b: &Tree, i: usize, j: usize, budget: &mut usize) -> Option<()> {
        let x = &a.nodes[i];
        let y = &b.nodes[j];
        if lower(x.bounds, y.bounds) >= self.sq {
            return Some(());
        }
        *budget = budget.checked_sub(1)?;
        let mut branches = if let Some([l, r]) = x
            .children
            .filter(|_| y.children.is_none() || x.end - x.start >= y.end - y.start)
        {
            [(l, j), (r, j)]
        } else if let Some([l, r]) = y.children {
            [(i, l), (i, r)]
        } else {
            for f in &a.faces[x.start..x.end] {
                for g in &b.faces[y.start..y.end] {
                    if lower(f.bounds, g.bounds) >= self.sq {
                        continue;
                    }
                    *budget = budget.checked_sub(1)?;
                    self.measure(f.points(&a.xyz), g.points(&b.xyz), f.id, g.id);
                    if self.sq == 0. {
                        return Some(());
                    }
                }
            }
            return Some(());
        };
        let bound = |(l, r): (usize, usize)| lower(a.nodes[l].bounds, b.nodes[r].bounds);
        if bound(branches[1]) < bound(branches[0]) {
            branches.swap(0, 1)
        }
        for (l, r) in branches {
            self.visit(a, b, l, r, budget)?
        }
        Some(())
    }
}

impl Tree {
    pub(crate) fn new(xyz: Vec<f64>, indices: &[f64], include_collapsed: bool) -> Option<Self> {
        if xyz.iter().any(|x| !x.is_finite() || x.abs() > 1e30) {
            return None;
        }
        let (mut faces, _) = surface(&xyz, indices, include_collapsed);
        if faces.is_empty() {
            return None;
        }
        let mut nodes = Vec::new();
        build(&mut nodes, &mut faces, 0);
        Some(Self { xyz, faces, nodes })
    }
    pub(crate) fn distance(&self, b: &Tree, budget: &mut usize) -> Option<[f64; 9]> {
        let a = self;
        let mut best = Best {
            sq: f64::INFINITY,
            result: [0.; 9],
        };
        best.visit(a, b, a.nodes.len() - 1, b.nodes.len() - 1, budget)?;
        if !best.sq.is_finite() {
            return None;
        }
        best.result[0] = best.sq.sqrt();
        Some(best.result)
    }
}

fn solve(mut p: &[f64]) -> Option<Vec<f64>> {
    let h = take(&mut p, 3)?;
    let count = integer(h[0])?;
    let num = integer(h[1])?;
    let objects = integer(h[2])?;
    if !(1..=64).contains(&count) || objects > 128 || num > objects {
        return None;
    }
    let pairs = take(&mut p, 2 * count)?;
    let data = meshes(&mut p, num)?;
    let mut trees = Vec::new();
    let mut remaining = 6_000_000usize;
    for _ in 0..objects {
        let row = take(&mut p, 18)?;
        let (vertices, indices) = *data.get(integer(row[0])?)?;
        remaining = remaining.checked_sub(vertices.len() + indices.len())?;
        let xyz: Vec<_> = vertices
            .chunks_exact(3)
            .flat_map(|v| transform(&row[2..], v))
            .collect();
        trees.push(Tree::new(xyz, indices, false)?);
    }
    let mut out = Vec::new();
    let mut budget = 20_000_000usize;
    for pair in pairs.chunks_exact(2) {
        if pair[0] == pair[1] {
            return None;
        }
        let a = trees.get(integer(pair[0])?)?;
        let b = trees.get(integer(pair[1])?)?;
        out.extend(a.distance(b, &mut budget)?)
    }
    Some(out)
}
pub fn run(packet: &mut [f64]) -> i32 {
    let Some(out) = solve(packet) else { return -1 };
    let Some(dest) = packet.get_mut(..out.len()) else {
        return -1;
    };
    dest.copy_from_slice(&out);
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pair() -> Vec<f64> {
        // Two instances of one triangle, with mirrored query order.
        let mut p = vec![
            2., 1., 2., 0., 1., 1., 0., 9., 3., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 1., 2.,
        ];
        for z in [3., -1.] {
            p.extend([
                0., 1., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., z, 1.,
            ])
        }
        p
    }
    #[test]
    fn shared_geometry_and_ordered_world_witnesses() {
        let mut p = pair();
        assert_eq!(run(&mut p), 0);
        assert_eq!([p[0], p[9]], [4., 4.]);
        assert_eq!([p[5], p[8], p[14], p[17]], [3., -1., -1., 3.]);
    }
    #[test]
    fn reject_invalid_input_before_writing() {
        let mut p = pair();
        for n in 0..p.len() {
            assert_eq!(run(&mut p[..n]), -1)
        }
        for (index, value) in [
            (0, 65.),
            (3, 1.),
            (4, 2.),
            (20, 3.),
            (9, f64::NAN),
            (21, 2.),
            (23, f64::INFINITY),
            (12, 0.),
        ] {
            let mut invalid = p.clone();
            invalid[index] = value;
            assert_eq!(run(&mut invalid), -1, "index {index}");
        }
    }
}
