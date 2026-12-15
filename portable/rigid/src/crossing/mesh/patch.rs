//! Clip triangles in primitive space. Accumulate co-planar supports in
//! world space so equal-distance ties follow the original traversal order.
use super::{poly::Solid, EPS};
use crate::{
    dot,
    geometry::{add, clip, norm2, rotate, scale, sub, Q, V},
};

#[derive(Default)]
pub(super) struct Patch {
    polygon: Vec<V>,
    scratch: Vec<V>,
    points: Vec<V>,
    depth: f64,
    normal: V,
}
impl Patch {
    fn cut(&mut self, n: V, h: f64) -> bool {
        self.scratch.clear();
        clip(&self.polygon, n, h, EPS, |p| {
            self.scratch.push(p);
            Some(())
        })
        .expect("growable clip buffer");
        std::mem::swap(&mut self.scratch, &mut self.polygon);
        !self.polygon.is_empty()
    }
    pub fn has_contact(&self) -> bool {
        !self.points.is_empty()
    }
    pub fn include(&mut self, shape: &Solid, points: [V; 3], orientation: Q, position: V) {
        let mut depth = f64::INFINITY;
        let mut normal = [0.; 3];
        if !shape.axes(points, |n, lo, hi| {
            let d = hi.min(-lo);
            if d < -EPS {
                return false;
            }
            if d < depth - EPS {
                depth = d;
                normal = if hi <= -lo { n } else { scale(n, -1.) }
            }
            true
        }) {
            return;
        }
        let world = rotate(orientation, normal);
        let replace = self.points.is_empty() || depth > self.depth + EPS;
        if !replace && ((depth - self.depth).abs() > EPS || dot(&world, &self.normal) <= 1. - 1e-10)
        {
            return;
        }
        self.polygon.clear();
        self.polygon.extend_from_slice(&points);
        if !shape.planes(|n| {
            let h = shape.reach(n);
            self.cut(n, h) && self.cut(scale(n, -1.), h)
        }) {
            return;
        }
        if replace {
            self.points.clear();
            self.depth = depth;
            self.normal = world;
        }
        let deepest = self
            .polygon
            .iter()
            .map(|p| dot(p, &normal))
            .fold(f64::NEG_INFINITY, f64::max);
        for &p in &self.polygon {
            if dot(&p, &normal) >= deepest - EPS {
                self.points.push(add(rotate(orientation, p), position, 1.))
            }
        }
    }
    // Greedy farthest-point sampling. With four supports, recomputing the
    // minimum costs at most six distances per point and needs no scratch.
    pub fn write(&self, h: &mut [f64]) -> usize {
        let Some(&first) = self.points.first() else {
            return 0;
        };
        let mut selected = [first; 4];
        let mut count = 1;
        while count < 4 {
            let mut best = EPS * EPS;
            let mut next = None;
            for &p in &self.points {
                let distance = selected[..count]
                    .iter()
                    .map(|&q| norm2(sub(p, q)))
                    .fold(f64::INFINITY, f64::min);
                if distance > best {
                    best = distance;
                    next = Some(p)
                }
            }
            let Some(p) = next else { break };
            selected[count] = p;
            count += 1;
        }
        h[31] = self.depth;
        h[32..35].copy_from_slice(&self.normal);
        for (out, p) in h[6..18].chunks_exact_mut(3).zip(&selected[..count]) {
            out.copy_from_slice(p)
        }
        count
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tolerance_depth_and_reversed_winding() {
        let plane = |z| [[-4., -4., z], [0., 4., z], [4., -4., z]];
        for cylinder in [false, true] {
            let shape = Solid::new([1., 1., 1.], cylinder);
            let mut patch = Patch::default();
            let q = [0., 0., 0., 1.];
            let origin = [0.; 3];
            patch.include(&shape, plane(-1. - 2. * EPS), q, origin);
            assert!(!patch.has_contact());
            patch.include(&shape, plane(-1. - EPS / 2.), q, origin);
            assert!(patch.has_contact());
            assert!(patch.depth < 0.);
            // Replace a shallower patch and discard its points. The winding
            // changes but the selected normal still points toward the body.
            let mut deeper = plane(-0.75);
            deeper.reverse();
            patch.include(&shape, deeper, q, origin);
            patch.include(&shape, plane(-0.9), q, origin);
            assert_eq!(patch.depth, 0.25);
            assert_eq!(patch.normal, [0., 0., 1.]);
            assert!(patch.points.iter().all(|p| p[2] == -0.75));
        }
    }
}
