//! Minimize squared centerline distance minus squared tapered width.
//! On the unit square only the interior minimum and four edges are needed.
use crate::{
    dot, entry,
    geometry::{add, cross, norm2, normalized, sub, V},
};
#[derive(Clone, Copy)]
pub struct Links {
    pub u: V,
    pub v: V,
    pub w: V,
}
#[derive(Clone, Copy)]
pub struct Witness {
    pub s: f64,
    pub t: f64,
    pub deficit: f64,
    pub depth: f64,
    pub correction: f64,
    pub normal: V,
    pub fraction: Option<f64>,
    pub limited: bool,
}
fn boundary(k: f64, d: f64) -> f64 {
    if k <= 0. {
        if k + 2. * d < 0. {
            1.
        } else {
            0.
        }
    } else {
        (-d / k).clamp(0., 1.)
    }
}
fn width(r: f64, b: f64, x: f64, y: f64) -> f64 {
    if r == b {
        r * (2. - x - y)
    } else {
        r * (1. - x) + b * (1. - y)
    }
}
impl Links {
    fn minimum(self, r: f64, b: f64) -> (f64, f64, f64) {
        let Self { u, v, w } = self;
        let a = norm2(u) - r * r;
        let m = -dot(&u, &v) - r * b;
        let c = norm2(v) - b * b;
        let d = dot(&w, &u) + r * (r + b);
        let e = -dot(&w, &v) + b * (r + b);
        let det = a * c - m * m;
        let mut best = (f64::INFINITY, 0., 0.);
        let mut candidate = |x: f64, y: f64| {
            let size = if r == b {
                r * r * (2. - x - y).powi(2)
            } else {
                width(r, b, x, y).powi(2)
            };
            let gap = norm2(add(add(w, u, x), v, -y)) - size;
            if gap < best.0 {
                best = (gap, x, y)
            }
        };
        if det > 0. && a > 0. {
            let x = (m * e - c * d) / det;
            let y = (m * d - a * e) / det;
            if (0.0..=1.).contains(&x) && (0.0..=1.).contains(&y) {
                candidate(x, y)
            }
        }
        candidate(0., boundary(c, e));
        candidate(1., boundary(c, e + m));
        candidate(boundary(a, d), 0.);
        candidate(boundary(a, d + m), 1.);
        best
    }
    fn at(self, delta: Self, time: f64) -> Self {
        Self {
            u: add(self.u, delta.u, time),
            v: add(self.v, delta.v, time),
            w: add(self.w, delta.w, time),
        }
    }
    pub fn contact(self, initial: Option<Self>, r: f64, b: f64) -> Witness {
        let tol = r.min(b).powi(2) * 1e-10;
        let mut result = Witness {
            s: 0.,
            t: 0.,
            deficit: 0.,
            depth: 0.,
            correction: 0.,
            normal: [0.; 3],
            fraction: None,
            limited: false,
        };
        let mut links = self;
        let mut change = None;
        let end = self.minimum(r, b);
        let mut min = end;
        if let Some(old) = initial {
            let delta = Self {
                u: sub(self.u, old.u),
                v: sub(self.v, old.v),
                w: sub(self.w, old.w),
            };
            // Relative travel is convex in both link coordinates. Bound by the corners.
            let far = add(delta.w, delta.u, 1.);
            let travel = norm2(delta.w)
                .max(norm2(far))
                .max(norm2(sub(delta.w, delta.v)))
                .max(norm2(sub(far, delta.v)))
                .sqrt();
            let start = old.minimum(r, b).0 + tol;
            if start >= 0. && travel > 0. {
                // The squared gap at time u is the endpoint chord minus
                // u(1-u) times squared travel at fixed link coordinates.
                let sample = |time| Some(old.at(delta, time).minimum(r, b).0 + tol);
                let clear = |a: f64, b: f64, w: f64| a.sqrt() + b.sqrt() >= w * travel;
                let (lower, hit) = entry::first(
                    sample,
                    clear,
                    |x| x,
                    start,
                    end.0 + tol,
                    24,
                    entry::LINK_BITS,
                )
                .expect("infallible link sample");
                result.fraction = hit.map(|h| h.0);
                result.limited = lower.is_finite()
                    && result.fraction.is_none_or(|f| f - lower > entry::PRECISION);
            }
            if result.fraction.is_none() && end.0 + tol >= 0. {
                return result;
            }
            links = old.at(delta, result.fraction.unwrap_or(1.));
            change = Some(delta);
            min = links.minimum(r, b);
        } else if end.0 + tol >= 0. {
            return result;
        }
        let (gap, s, t) = min;
        let Self { u, v, w } = links;
        let mut n = add(add(w, u, s), v, -t);
        let mut distance = norm2(n).sqrt();
        if distance < 1e-10 {
            n = cross(u, v);
            if norm2(n) < 1e-20 {
                n = if u[0].abs() < u[2].abs() {
                    [0., u[2], -u[1]]
                } else {
                    [-u[1], u[0], 0.]
                };
                if norm2(n) == 0. {
                    n = [1., 0., 0.]
                }
            }
        }
        if let (Some(f), Some(delta)) = (result.fraction, change) {
            n = normalized(n);
            distance +=
                (1. - f) * (dot(&n, &delta.w) + s * dot(&n, &delta.u) - t * dot(&n, &delta.v));
            if distance >= width(r, b, s, t) {
                return result;
            }
        }
        let correction = if r == b {
            r * ((1. - s) + (1. - t))
        } else {
            width(r, b, s, t)
        };
        Witness {
            s,
            t,
            deficit: -gap,
            correction: correction - distance,
            depth: width(r, b, s, t) - distance,
            normal: n,
            ..result
        }
    }
}
