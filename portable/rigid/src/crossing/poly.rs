//! Translating polyhedra. Cylinders use the same inscribed 64-gon phase
//! as the discrete manifolds. Opposite sides share a separating direction.
pub(crate) mod pair;
use super::{Path, Sweep};
use crate::{
    dot,
    geometry::{add, cross, norm2, normalized, scale, sub, vec3, V},
    PAD,
};
use std::sync::OnceLock;
const X: V = [1., 0., 0.];
const Y: V = [0., 1., 0.];
const Z: V = [0., 0., 1.];
const HALF: usize = 32;
const STEP: f64 = std::f64::consts::PI / HALF as f64;
// Cyclic order preserves both sides when clipping a full support feature.
pub(crate) fn support_feature(
    vertices: &[V],
    axis: V,
    radius: f64,
    height: f64,
    n: V,
    eps: f64,
) -> Vec<V> {
    let best = vertices
        .iter()
        .map(|v| dot(v, &n))
        .fold(f64::NEG_INFINITY, f64::max);
    let h = if dot(&n, &axis) < 0. { -height } else { height };
    let mut poly = Vec::new();
    for &p in vertices {
        if (best - dot(&p, &n)) * radius <= eps {
            poly.push(add(scale(p, radius), axis, h))
        }
    }
    if (dot(&n, &axis) * h).abs() <= eps {
        for i in (0..poly.len()).rev() {
            poly.push(add(poly[i], axis, -2. * h))
        }
    }
    poly
}

// Symmetry reduces a regular rim with an even number of octants to one octant.
pub(crate) fn rim_reach(x: f64, y: f64, rim: &[(f64, f64)]) -> f64 {
    let (x, y) = (x.abs(), y.abs());
    let (x, y) = (x.max(y), x.min(y));
    rim.iter()
        .fold(0_f64, |best, &(s, c)| best.max(x * c + y * s))
}
struct Prism {
    axis: V,
    u: V,
    v: V,
    radius: f64,
    height: f64,
}
impl Prism {
    fn read(row: &[f64], u: V) -> Self {
        let axis = vec3(row);
        Self {
            axis,
            u,
            v: normalized(cross(axis, u)),
            radius: row[3],
            height: row[4],
        }
    }

    fn faces(&self) -> [V; HALF] {
        static NORMALS: OnceLock<[(f64, f64); HALF]> = OnceLock::new();
        let normals =
            NORMALS.get_or_init(|| std::array::from_fn(|i| libm::sincos((i as f64 + 0.5) * STEP)));
        normals.map(|(s, c)| add(scale(self.u, c), self.v, s))
    }
    fn reach(&self, n: V) -> f64 {
        // Reflection and coordinate exchange fold a regular 64-gon into
        // one octant. Its nine vertices suffice for the support maximum.
        static OCTANT: OnceLock<[(f64, f64); HALF / 4 + 1]> = OnceLock::new();
        let rim = OCTANT.get_or_init(|| std::array::from_fn(|i| libm::sincos(i as f64 * STEP)));
        let reach = rim_reach(dot(&n, &self.u), dot(&n, &self.v), rim);
        self.height * dot(&n, &self.axis).abs() + self.radius * reach
    }
    fn edges(&self, faces: &[V; HALF]) -> [V; HALF + 1] {
        std::array::from_fn(|i| {
            if i == 0 {
                self.axis
            } else {
                cross(self.axis, faces[i - 1])
            }
        })
    }
}

fn edge_pairs(a: &[V], b: &[V], threshold: f64, mut test: impl FnMut(V) -> bool) -> bool {
    for &x in a {
        for &y in b {
            let axis = cross(x, y);
            if norm2(axis) > threshold && !test(normalized(axis)) {
                return false;
            }
        }
    }
    true
}

pub(super) fn skew(path: Path, p: &[f64], entry: bool) -> Option<f64> {
    let u = vec3(p);
    let a = Prism::read(&p[3..], u);
    let b = Prism::read(&p[8..], u);
    let mut sweep = Sweep::new(path, PAD);
    if !pair_axes(&a, &b, |n| sweep.test(n, a.reach(n) + b.reach(n), 0.)) {
        return None;
    }
    sweep.hit(entry)
}

fn pair_axes(a: &Prism, b: &Prism, mut test: impl FnMut(V) -> bool) -> bool {
    if !test(a.axis) || !test(b.axis) || !test(a.u) {
        return false;
    }
    let fa = a.faces();
    let fb = b.faces();
    fa.iter().chain(&fb).all(|&n| test(n)) && edge_pairs(&a.edges(&fa), &b.edges(&fb), 1e-22, test)
}

// The triangle is expressed relative to the initial primitive center, in
// primitive space. Its projected interval can be asymmetric about zero.
pub(super) fn triangle(path: Path, p: &[f64], cylinder: bool) -> Option<f64> {
    let half = vec3(p);
    let points = [vec3(&p[3..]), vec3(&p[6..]), vec3(&p[9..])];
    triangle_points(path, half, points, cylinder, false)
}
pub(super) fn triangle_points(
    path: Path,
    half: V,
    points: [V; 3],
    cylinder: bool,
    entry: bool,
) -> Option<f64> {
    let mut sweep = Sweep::new(path, 1e-8);
    let shape = Solid::new(half, cylinder);
    if !shape.axes(points, |n, lo, hi| {
        sweep.test(n, (hi - lo) / 2., (lo + hi) / 2.)
    }) {
        return None;
    }
    sweep.hit(entry)
}

pub(super) struct Solid {
    half: V,
    prism: Option<Prism>,
}
impl Solid {
    pub fn new(half: V, cylinder: bool) -> Self {
        Self {
            half,
            prism: cylinder.then_some(Prism {
                axis: Z,
                u: X,
                v: Y,
                radius: half[0].max(half[1]),
                height: half[2],
            }),
        }
    }
    pub fn reach(&self, n: V) -> f64 {
        match &self.prism {
            Some(prism) => prism.reach(n),
            None => dot(&n.map(f64::abs), &self.half),
        }
    }
    pub fn planes(&self, mut test: impl FnMut(V) -> bool) -> bool {
        match &self.prism {
            Some(prism) => test(Z) && prism.faces().into_iter().all(test),
            None => [X, Y, Z].into_iter().all(test),
        }
    }
    pub fn axes(&self, points: [V; 3], mut visit: impl FnMut(V, f64, f64) -> bool) -> bool {
        let mut test = |n: V| {
            let h = self.reach(n);
            let [a, b, c] = points.map(|q| dot(&q, &n));
            visit(n, a.min(b).min(c) - h, a.max(b).max(c) + h)
        };
        let normal = normalized(cross(sub(points[2], points[1]), sub(points[0], points[1])));
        if !test(normal) || !self.planes(&mut test) {
            return false;
        }
        let edges: [V; 3] =
            std::array::from_fn(|i| normalized(sub(points[i], points[(i + 1) % 3])));
        match &self.prism {
            Some(prism) => edge_pairs(&edges, &prism.edges(&prism.faces()), 1e-24, test),
            None => edge_pairs(&edges, &[X, Y, Z], 1e-24, test),
        }
    }
    pub fn gap(&self, points: [V; 3]) -> (f64, V) {
        let mut gap = f64::NEG_INFINITY;
        let mut normal = [0.; 3];
        self.axes(points, |n, lo, hi| {
            if lo.max(-hi) > gap {
                gap = lo.max(-hi);
                normal = if lo > -hi { scale(n, -1.) } else { n };
            }
            true
        });
        (gap, normal)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folded_support_matches_all_vertices_in_every_octant() {
        let prism = Prism {
            axis: Z,
            u: X,
            v: Y,
            radius: 2.3,
            height: 1.2,
        };
        for i in 0..1024 {
            let (y, x) = libm::sincos(i as f64 * STEP / 16.);
            let n = [x, y, x - y];
            let mut support = f64::NEG_INFINITY;
            for j in 0..2 * HALF {
                let (s, c) = libm::sincos(j as f64 * STEP);
                for h in [-prism.height, prism.height] {
                    support = support.max(dot(&n, &[c * prism.radius, s * prism.radius, h]));
                }
            }
            assert!((prism.reach(n) - support).abs() < 4e-15);
        }
    }
}
