//! Continuous contact for a tapered link and a moving convex solid.
//! Look left first and preserve unresolved intervals in the returned bracket.
use super::{add, dot, local, rotate, sub, vec3, Shape, Solid, Q, V};
use crate::geometry::lerp;

const PRECISION: f64 = 1. / 16777216.;
fn length(v: V) -> f64 {
    dot(&v, &v).sqrt()
}

struct Rotation {
    a: Q,
    b: Q,
    angle: f64,
}
impl Rotation {
    fn new(a: Q, mut b: Q) -> Self {
        let d = dot(&a, &b) + a[3] * b[3];
        if d < 0. {
            b = b.map(|x| -x)
        }
        Self {
            a,
            b,
            angle: libm::acos(d.abs().min(1.)),
        }
    }
    // Follow the shortest arc at constant angular speed to respect the travel bound.
    fn at(&self, t: f64) -> Q {
        if self.a == self.b {
            return self.a;
        }
        let theta = self.angle;
        let (s, u) = if theta == 0. {
            (1. - t, t)
        } else {
            let denom = libm::sin(theta);
            (
                libm::sin((1. - t) * theta) / denom,
                libm::sin(t * theta) / denom,
            )
        };
        let q: Q = std::array::from_fn(|i| self.a[i] * s + self.b[i] * u);
        let norm = (dot(&q, &q) + q[3] * q[3]).sqrt();
        q.map(|x| x / norm)
    }
}

#[derive(Clone, Copy)]
struct Sample {
    gap: f64,
    left: f64,
    right: f64,
    va: f64,
    vb: f64,
    forward: f64,
    backward: f64,
    n: V,
    t: f64,
}
fn duration(d: f64, speed: f64) -> f64 {
    if d <= 0. {
        0.
    } else if speed <= 0. {
        f64::INFINITY
    } else {
        d / speed
    }
}
// Blend endpoint separating planes. Their chord loses at most
// u(1-u) times the change in projected travel at each end of the link.
fn span_clear(a: f64, b: f64, loss: f64) -> bool {
    a >= 0. && b >= 0. && (loss <= a + b || (a.sqrt() + b.sqrt()).powi(2) >= loss)
}
struct Search<F> {
    sample: F,
    arc: f64,
    travel: f64,
    lower: f64,
    budget: usize,
}
impl<F: Fn(f64) -> Option<Sample>> Search<F> {
    fn clear(&self, a: Sample, b: Sample, w: f64) -> bool {
        a.gap + b.gap >= w * self.travel
            || a.forward + b.backward >= w
            || (span_clear(a.left, b.left, w * (b.va - a.va + 2. * self.arc))
                && span_clear(a.right, b.right, w * (b.vb - a.vb + 2. * self.arc)))
    }
    fn find(
        &mut self,
        lo: f64,
        hi: f64,
        a: Sample,
        b: Sample,
        depth: u32,
    ) -> Result<Option<(f64, Sample)>, ()> {
        if b.gap >= 0. && self.clear(a, b, hi - lo) {
            return Ok(None);
        }
        let earliest = lo.min(self.lower);
        let done = b.gap < 0.
            && (hi - earliest <= PRECISION || (depth >= 24 && lo - earliest >= PRECISION));
        if done || depth >= 42 || self.budget == 0 {
            self.lower = earliest;
            return Ok((b.gap < 0.).then_some((hi, b)));
        }
        self.budget -= 1;
        let mid = (lo + hi) * 0.5;
        let m = (self.sample)(mid).ok_or(())?;
        if let Some(hit) = self.find(lo, mid, a, m, depth + 1)? {
            return Ok(Some(hit));
        }
        self.find(mid, hi, m, b, depth + 1)
    }
}

// Final solid(11), initial center and quaternion(7), initial and final
// link endpoints(12), radii(2), tolerance, angular travel bound.
// Output lower, upper, link parameter, normal, arm, transported normal.
// Flags: 1 hit, 2 unresolved, 4 initially overlapping.
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() != 46 || !p[..34].iter().all(|x| x.is_finite()) || p[30..34].iter().any(|x| *x < 0.)
    {
        return -1;
    }
    let Some(solid) = Solid::parse(p) else {
        return -1;
    };
    let origin = vec3(&p[11..]);
    let rot = Rotation::new([p[14], p[15], p[16], p[17]], solid.rotation);
    let (a, b, c, d) = (
        vec3(&p[18..]),
        vec3(&p[21..]),
        vec3(&p[24..]),
        vec3(&p[27..]),
    );
    let (r, tip, tol, arc) = (p[30], p[31], p[32], p[33]);
    let drift = sub(solid.center, origin);
    let da = sub(sub(c, a), drift);
    let db = sub(sub(d, b), drift);
    let travel = length(da).max(length(db)) + arc;
    let sample = |time: f64| {
        let start = lerp(a, c, time);
        let end = lerp(b, d, time);
        let pose = Solid {
            center: lerp(origin, solid.center, time),
            rotation: rot.at(time),
            ..solid
        };
        let (hit, t, _) = pose.link(start, end, r, tip, 48)?;
        let n = hit.normal;
        let gap = tol - hit.depth;
        let slope = dot(&n, &end) - dot(&n, &start) + r - tip;
        let left = gap - t * slope;
        let right = gap + (1. - t) * slope;
        let (va, vb) = (dot(&n, &da), dot(&n, &db));
        Some(Sample {
            gap,
            left,
            right,
            va,
            vb,
            n,
            t,
            forward: duration(left, arc - va).min(duration(right, arc - vb)),
            backward: duration(left, arc + va).min(duration(right, arc + vb)),
        })
    };
    let Some(start) = sample(0.) else { return -1 };
    if start.gap < 0. {
        return 4;
    }
    if travel == 0. || start.forward >= 1. {
        return 0;
    }
    let Some(end) = sample(1.) else { return -1 };
    let mut search = Search {
        sample,
        travel,
        arc,
        lower: f64::INFINITY,
        budget: 256,
    };
    let (time, hit) = match search.find(0., 1., start, end, 0) {
        Err(()) => return -1,
        Ok(None) => return if search.lower.is_finite() { 2 } else { 0 },
        Ok(Some(pair)) => pair,
    };
    let lower = search.lower;
    let Sample { n, t, .. } = hit;
    let point = lerp(lerp(a, c, time), lerp(b, d, time), t);
    let arm = add(
        sub(point, lerp(origin, solid.center, time)),
        n,
        -(r * (1. - t) + tip * t),
    );
    let final_n = match solid.shape {
        Shape::Sphere(_) => n,
        _ => rotate(solid.rotation, local(rot.at(time), n)),
    };
    p[34..37].copy_from_slice(&[lower, time, t]);
    p[37..40].copy_from_slice(&n);
    p[40..43].copy_from_slice(&arm);
    p[43..46].copy_from_slice(&final_n);
    if time - lower > PRECISION {
        3
    } else {
        1
    }
}
#[test]
fn blended_plane_bounds() {
    assert!(span_clear(1., 4., 9.));
    assert!(!span_clear(1., 4., 9.000001));
    assert!(!span_clear(-0.001, 4., -1.));
    assert!(span_clear(0., 4., 4.));
    assert!(!span_clear(0., 4., 4.001));
}

#[test]
fn fast_sphere_inside_one_tick() {
    let mut p = [0.; 46];
    p[0] = 1.;
    p[1] = 100.;
    p[7] = 1.;
    p[8] = 1.;
    p[11] = -100.;
    p[17] = 1.;
    // Degenerate stationary link and a fast obstacle. Both endpoint poses miss.
    assert_eq!(run(&mut p), 1);
    assert!(p[34] <= 0.495 && p[35] > 0.495 && p[35] - p[34] <= PRECISION);
    assert_eq!(p[37], 1.);
    p[11] = 0.;
    assert_eq!(run(&mut p), 4);
    assert_eq!(run(&mut p[..45]), -1);
}
