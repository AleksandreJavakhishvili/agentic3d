//! Shared triangle bounds for contact and clearance queries.
use crate::geometry::{cross, norm2, sub, vec3, V};
#[derive(Clone, Copy)]
pub(super) struct Bounds {
    pub(super) lo: V,
    pub(super) hi: V,
}
impl Bounds {
    pub(super) fn empty() -> Self {
        Self {
            lo: [f64::INFINITY; 3],
            hi: [f64::NEG_INFINITY; 3],
        }
    }
    pub(super) fn include(&mut self, p: V) {
        for (k, x) in p.into_iter().enumerate() {
            self.lo[k] = self.lo[k].min(x);
            self.hi[k] = self.hi[k].max(x);
        }
    }
    pub(super) fn overlaps(self, b: Self) -> bool {
        (0..3).all(|k| self.lo[k] <= b.hi[k] && b.lo[k] <= self.hi[k])
    }
}

pub(super) struct Face {
    pub(super) id: usize,
    pub(super) indices: [usize; 3],
    pub(super) bounds: Bounds,
}
impl Face {
    pub(super) fn points(&self, xyz: &[f64]) -> [V; 3] {
        self.indices.map(|i| vec3(&xyz[3 * i..]))
    }
}
pub(super) fn edges([a, b, c]: [V; 3]) -> [V; 3] {
    [sub(b, a), sub(c, b), sub(a, c)]
}

// Median splits give bounded recursion even for many concentric faces.
// Children occupy consecutive ranges in the reordered face buffer.
pub(super) struct Node {
    pub(super) bounds: Bounds,
    pub(super) start: usize,
    pub(super) end: usize,
    pub(super) children: Option<[usize; 2]>,
}
pub(super) fn build(nodes: &mut Vec<Node>, faces: &mut [Face], start: usize) -> usize {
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

pub(super) fn surface(xyz: &[f64], indices: &[f64], include_collapsed: bool) -> (Vec<Face>, usize) {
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
            if !include_collapsed {
                continue;
            }
        }
        for p in points {
            face.bounds.include(p)
        }
        faces.push(face)
    }
    (faces, collapsed)
}
