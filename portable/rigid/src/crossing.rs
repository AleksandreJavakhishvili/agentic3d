//! Continuous contact along p + t*v + t²*a. Rigid sweeps use one normalized
//! interval. Shape casts can use a distance limit instead.
use crate::{
    dot,
    geometry::{vec3, V},
};
mod cylinder;
pub(super) mod mesh;
pub(super) mod poly;
mod sphere;
pub(super) mod world;
#[derive(Clone, Copy)]
pub(super) struct Path {
    pub p: V,
    pub v: V,
    pub a: V,
}

impl Path {
    // Project relative motion onto the starting contact normal. A return
    // to the support plane is possible only after a resolvable excursion.
    pub(crate) fn departure_peak(self, normal: &[f64], depth: f64) -> Option<f64> {
        let speed = dot(&self.v, normal);
        let curvature = dot(&self.a, normal);
        if speed <= 0.
            || curvature >= 0.
            || speed + curvature > 1e-8
            || depth.abs() > crate::contacts::GAP
        {
            return None;
        }
        let peak = -0.5 * speed / curvature;
        if peak >= 1. || 0.5 * speed * peak <= crate::contacts::GAP + depth.abs() {
            return None;
        }
        Some(peak)
    }

    fn map(self, f: impl Fn(V) -> V) -> Self {
        Self {
            p: f(self.p),
            v: f(self.v),
            a: f(self.a),
        }
    }
}

// Two roots per boundary at most. A repeated root is a valid point contact.
fn cuts(out: &mut [f64], p: f64, v: f64, a: f64, end: f64) -> usize {
    let mut n = 0;
    let mut add = |t: f64| {
        if t > 0. && t < end {
            out[n] = t;
            n += 1
        }
    };
    if a == 0. {
        if v != 0. {
            add(-p / v)
        }
    } else {
        let d = v * v - 4. * a * p;
        if d == 0. {
            add(-v / (2. * a))
        } else if d > 0. {
            let q = -0.5 * (v + if v < 0. { -d.sqrt() } else { d.sqrt() });
            add(q / a);
            add(p / q)
        }
    }
    n
}

type Span = (f64, f64);
fn include(out: &mut Vec<Span>, left: f64, right: f64) {
    if let Some(last) = out.last_mut() {
        if last.1 == left {
            last.1 = right;
            return;
        }
    }
    out.push((left, right));
}

// Linear paths only need a pair of scalar bounds. A curved path may exit
// and re-enter a slab, so retain all disjoint spans until every axis is tested.
pub(super) struct Sweep {
    path: Path,
    tolerance: f64,
    start_inside: bool,
    end_inside: bool,
    lo: f64,
    hi: f64,
    spans: Vec<Span>,
    next: Vec<Span>,
}
impl Sweep {
    pub fn new(path: Path, tolerance: f64) -> Self {
        Self {
            path,
            tolerance,
            start_inside: true,
            end_inside: true,
            lo: 0.,
            hi: 1.,
            spans: Vec::new(),
            next: Vec::new(),
        }
    }
    pub fn test(&mut self, axis: V, extent: f64, center: f64) -> bool {
        let p = dot(&self.path.p, &axis) - center;
        let v = dot(&self.path.v, &axis);
        let a = dot(&self.path.a, &axis);
        self.start_inside &= p.abs() <= extent + self.tolerance;
        self.end_inside &= (p + v + a).abs() <= extent + self.tolerance;
        if p.abs() + v.abs() + a.abs() <= extent {
            return true;
        }
        if p.abs() > extent + v.abs() + a.abs() + self.tolerance {
            return false;
        }
        let slack = self.tolerance / 2.;
        if self.spans.is_empty() {
            if a == 0. {
                if v == 0. {
                    return p.abs() <= extent + slack;
                }
                let edge = if v > 0. { extent } else { -extent };
                self.lo = self.lo.max((-edge - p) / v);
                self.hi = self.hi.min((edge - p) / v);
                return self.lo <= self.hi;
            }
            self.spans.push((self.lo, self.hi));
        }
        let mut roots = [0.; 4];
        let mut n = cuts(&mut roots, p - extent, v, a, 1.);
        n += cuts(&mut roots[n..], p + extent, v, a, 1.);
        roots[..n].sort_unstable_by(f64::total_cmp);
        let inside = |t: f64, pad: f64| (p + t * (v + t * a)).abs() <= extent + pad;
        let out = &mut self.next;
        out.clear();
        for &(mut begin, right) in &self.spans {
            // Slop only applies to points. Slop at a midpoint can erase a
            // shallow gap on either side of a tangent.
            if inside(begin, slack) {
                include(out, begin, begin)
            }
            for &t in &roots[..n] {
                if t <= begin || t >= right {
                    continue;
                }
                if inside((begin + t) / 2., 0.) {
                    include(out, begin, t)
                } else {
                    include(out, t, t)
                }
                begin = t;
            }
            if inside((begin + right) / 2., 0.) {
                include(out, begin, right)
            } else if inside(right, slack) {
                include(out, right, right)
            }
        }
        std::mem::swap(&mut self.spans, out);
        !self.spans.is_empty()
    }
    pub fn hit(&self, entry: bool) -> Option<f64> {
        let t = self.spans.first().map_or(self.lo, |s| s.0);
        (!self.start_inside && (entry || !self.end_inside) && t > 0. && t < 1.).then_some(t)
    }
}

// mode | position, velocity, quadratic displacement | shape data | time
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() != 24 {
        return -1;
    }
    // Validate only the active shape fields. A rejected query must not
    // poison the next, shorter query sharing the scratch allocation.
    let end_input = match p[0] {
        0. => 13,
        1. | 2. | 3. => 16,
        4. | 5. | 13. | 14. => 22,
        15. | 16. => 13,
        6. | 7. => 23,
        8. | 9. => 15,
        10. | 11. | 12. => 21,
        _ => return -1,
    };
    if !p[..end_input].iter().all(|x| x.is_finite()) {
        return -1;
    }
    let path = Path {
        p: vec3(&p[1..]),
        v: vec3(&p[4..]),
        a: vec3(&p[7..]),
    };
    let radius = p[10];
    let start = p[11];
    let end = p[12];
    if p[0] <= 3. && (radius < 0. || start < 0. || end < start) {
        return -1;
    }
    let t = match p[0] {
        0. => sphere::entry(path, radius, start, end),
        1. | 2. | 3. if p[13..16].iter().all(|&x| x >= 0.) && start == 0. => {
            let half = vec3(&p[13..]);
            if p[0] != 1. && !sphere::eligible(path, radius, half, p[0] == 3.) {
                return 0;
            }
            sphere::box_path(path, radius, half, end)
        }
        4. | 5. if p[10..13].iter().all(|&x| x >= 0.) => poly::triangle(path, &p[10..], p[0] == 5.),
        // Rotating mesh queries use the same separation axes and support as clipping.
        13. | 14. | 15. | 16. if p[10..13].iter().all(|&x| x >= 0.) => {
            let solid = poly::Solid::new(vec3(&p[10..]), matches!(p[0], 14. | 16.));
            if p[0] >= 15. {
                p[23] = solid.reach(path.p)
            } else {
                let (gap, n) = solid.gap([vec3(&p[13..]), vec3(&p[16..]), vec3(&p[19..])]);
                p[4..7].copy_from_slice(&n);
                p[23] = gap;
            }
            return if p[23].is_finite() { 1 } else { -1 };
        }
        6. | 7. if [16, 17, 21, 22].iter().all(|&i| p[i] >= 0.) => {
            poly::skew(path, &p[10..], p[0] == 7.)
        }
        8. | 9. if p[10..15].iter().all(|&x| x >= 0.) => {
            let margin = if p[12] == 0. { crate::PAD } else { 1e-8 };
            match cylinder::advance(path, p[0] == 9., margin, cylinder::aligned(&p[10..])) {
                Ok(time) => time,
                Err(()) => return -2,
            }
        }
        10. | 11. | 12. if p[10] >= 0. && p[11] >= 0. => {
            let plane = cylinder::oblique(&p[10..]);
            if p[0] == 12. {
                let (gap, n) = plane(path.p);
                if !gap.is_finite() {
                    return -1;
                }
                p[4..7].copy_from_slice(&n);
                p[23] = gap;
                return 1;
            }
            match cylinder::advance(path, p[0] == 11., 1e-8, plane) {
                Ok(time) => time,
                Err(()) => return -2,
            }
        }
        _ => return -1,
    };
    match t {
        Some(t) if t.is_finite() => {
            p[23] = t;
            1
        }
        None => 0,
        _ => -1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sphere_endpoints_and_cast_limits() {
        let mut p = [0.; 24];
        p[1] = 4.;
        p[4] = -1.;
        p[10] = 1.;
        p[12] = 3.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[23], 3.);
        p[0] = 1.;
        p[13..16].fill(1.);
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[23], 2.);
        p[12] = 1.;
        assert_eq!(run(&mut p), 0);
        p[0] = 2.;
        p[4] = -4.;
        assert_eq!(run(&mut p), 0);
        p[0] = 3.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[23], 0.5);
        p[1] = f64::NAN;
        assert_eq!(run(&mut p), -1);
        assert_eq!(run(&mut p[..23]), -1);
    }

    #[test]
    fn curved_slab_preserves_tangent_and_second_span() {
        let x = [1., 0., 0.];
        let mut tangent = Sweep::new(
            Path {
                p: [3., 0., 0.],
                v: [-4., 0., 0.],
                a: [4., 0., 0.],
            },
            1e-8,
        );
        assert!(tangent.test(x, 2., 0.));
        assert_eq!(tangent.hit(false), Some(0.5));
        // x = 3 - 16t + 16t². Only the second visit overlaps y.
        let mut sweep = Sweep::new(
            Path {
                p: [3., 0., 0.],
                v: [-16., 1., 0.],
                a: [16., 0., 0.],
            },
            1e-8,
        );
        assert!(sweep.test(x, 0.25, 0.));
        assert!(sweep.test([0., 1., 0.], 0.2, 0.75));
        let t = sweep.hit(false).unwrap();
        assert!((t - (0.5 + 0.75_f64.sqrt() / 4.)).abs() < 1e-15);
    }
}
