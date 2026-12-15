//! Cylinder contacts and rotating separation probes in the second body's
//! translated frame. Parallel cylinders keep analytic circular footprints.
use super::{pair_axes, Prism, HALF, STEP, X, Y};
use crate::{
    dot,
    geometry::{add, cross, cut, length, norm2, normalized, scale, spread, sub, vec3, V},
};
use std::sync::OnceLock;
const EPS: f64 = 2e-8;
const PARALLEL: f64 = 1e-8;
pub(crate) fn parallel(c: V) -> bool {
    norm2(c) < PARALLEL * PARALLEL
}

fn signed(n: V, d: f64) -> V {
    if d < 0. {
        scale(n, -1.)
    } else {
        n
    }
}

fn aligned(a: &Prism, b: &Prism, d: V, gap: bool, out: &mut [f64]) -> usize {
    let z = b.axis;
    let axial = dot(&d, &z);
    let radial = add(d, z, -axial);
    let dist = length(radial);
    let cap = a.height + b.height - axial.abs();
    let side = a.radius + b.radius - dist;
    let depth = cap.min(side);
    if !gap && depth < -EPS {
        return 0;
    }
    let u = if dist > EPS || gap {
        normalized(radial)
    } else {
        normalized(cross(if z[0].abs() < 0.8 { X } else { Y }, z))
    };
    let n = if side < cap { u } else { signed(z, axial) };
    out[..3].copy_from_slice(&n);
    out[3] = if gap { -depth } else { depth };
    if gap {
        return 1;
    }
    let mut count = 0;
    let mut push = |p: V| {
        let i = 4 + 3 * count;
        out[i..i + 3].copy_from_slice(&p);
        count += 1;
    };
    if side < cap {
        let bottom = (-b.height).max(axial - a.height);
        let top = b.height.min(axial + a.height);
        let p = scale(u, b.radius - side / 2.);
        push(add(p, z, bottom));
        if top - bottom > EPS {
            push(add(p, z, top))
        }
    } else {
        let origin = scale(n, b.height - cap / 2.);
        let lo = (-b.radius).max(dist - a.radius);
        let hi = b.radius.min(dist + a.radius);
        push(add(origin, u, lo));
        if hi - lo > EPS {
            push(add(origin, u, hi));
            // The smaller diameter replaces the common chord for nested discs.
            let x = if dist <= (a.radius - b.radius).abs() || dist < EPS {
                if a.radius < b.radius {
                    dist
                } else {
                    0.
                }
            } else {
                (b.radius * b.radius - a.radius * a.radius + dist * dist) / (2. * dist)
            };
            let half = (b.radius * b.radius - x * x)
                .min(a.radius * a.radius - (x - dist).powi(2))
                .max(0.)
                .sqrt();
            let v = cross(z, u);
            for offset in [-half, half] {
                push(add(add(origin, u, x), v, offset))
            }
        }
    }
    count
}

impl Prism {
    // Cyclic order matters when clipping a cap or a side spanning both rims.
    fn support(&self, n: V) -> Vec<V> {
        static RIM: OnceLock<[(f64, f64); 2 * HALF]> = OnceLock::new();
        let rim = RIM.get_or_init(|| std::array::from_fn(|i| libm::sincos(i as f64 * STEP)));
        let vertices = rim.map(|(s, c)| add(scale(self.u, c), self.v, s));
        let best = vertices
            .iter()
            .map(|v| dot(v, &n))
            .fold(f64::NEG_INFINITY, f64::max);
        let h = if dot(&n, &self.axis) < 0. {
            -self.height
        } else {
            self.height
        };
        let mut poly = Vec::new();
        for p in vertices {
            if (best - dot(&p, &n)) * self.radius <= EPS {
                poly.push(add(scale(p, self.radius), self.axis, h))
            }
        }
        if (dot(&n, &self.axis) * h).abs() <= EPS {
            for i in (0..poly.len()).rev() {
                poly.push(add(poly[i], self.axis, -2. * h))
            }
        }
        poly
    }
}

fn skew(a: &Prism, b: &Prism, d: V, gap: bool, out: &mut [f64]) -> usize {
    if !gap && dot(&d, &a.u).abs() > a.radius + b.radius + EPS {
        return 0;
    }
    let mut depth = f64::INFINITY;
    let mut n = [0.; 3];
    let mut minimum = f64::INFINITY;
    let mut exact = [0.; 3];
    if !pair_axes(a, b, |axis| {
        let offset = dot(&d, &axis);
        let amount = a.reach(axis) + b.reach(axis) - offset.abs();
        if !gap && amount < -EPS {
            return false;
        }
        if amount < minimum {
            minimum = amount;
            exact = signed(axis, offset)
        }
        if amount < depth - EPS {
            depth = amount;
            n = signed(axis, offset)
        }
        true
    }) {
        return 0;
    }
    if gap {
        out[..3].copy_from_slice(&exact);
        out[3] = -minimum;
        return 1;
    }
    let count = patch(a, b, d, n, depth, out);
    // Nearly parallel caps can tie within EPS yet expose different rim
    // features. If the preferred feature misses, use the true SAT minimum.
    if count == 0 && minimum < depth {
        patch(a, b, d, exact, minimum, out)
    } else {
        count
    }
}

fn patch(a: &Prism, b: &Prism, d: V, n: V, depth: f64, out: &mut [f64]) -> usize {
    out[..3].copy_from_slice(&n);
    out[3] = depth;
    let moved = add(d, n, depth);
    let mut poly = b.support(n);
    let mut scratch = Vec::new();
    let apothem = a.radius * libm::cos(STEP / 2.);
    for (i, face) in std::iter::once(a.axis).chain(a.faces()).enumerate() {
        let limit = if i == 0 { a.height } else { apothem } + 4. * EPS;
        let offset = dot(&moved, &face);
        if !cut(&mut poly, &mut scratch, face, limit + offset, 0.)
            || !cut(
                &mut poly,
                &mut scratch,
                scale(face, -1.),
                limit - offset,
                0.,
            )
        {
            return 0;
        }
    }
    let mut selected = [[0.; 3]; 4];
    let count = spread(&poly, EPS * 16., &mut selected);
    for (point, p) in out[4..].chunks_exact_mut(3).zip(&selected[..count]) {
        point.copy_from_slice(&add(*p, n, -depth / 2.));
    }
    count
}

// Bound the common perpendicular's deviation from its chord over a rotation
// interval. Infinity asks the arc search to subdivide near a phase flip.
fn rim_error(p: &[f64]) -> f64 {
    let left = vec3(p);
    let right = vec3(&p[3..]);
    let s = p[6] * p[7];
    let k = p[6] * p[6] * p[8];
    let radius = p[9];
    let m = k + s * s;
    let chord = sub(right, left);
    let size = length(chord);
    if length(left).max(length(right)) + m / 8. < PARALLEL {
        return radius * k / 8.;
    }
    let closest = if size > 0. {
        (-dot(&left, &chord) / (size * size)).clamp(0., 1.)
    } else {
        0.
    };
    let lower = length(add(left, chord, closest)) - m / 8.;
    if lower < PARALLEL {
        return f64::INFINITY;
    }
    let relative = (size + m / 2.) / lower;
    let transverse = length(cross(left, right)) + m * size / 8.;
    let u1 = relative.min((transverse / lower + m / 2.) / lower);
    let u2 = m / lower + 2. * relative * u1 + u1 * u1;
    let v2 = k + 2. * s * u1 + u2;
    radius * (u2 + v2) / 8.
}

// [mode, delta or direction, two (axis,radius,half-height) rows | normal,
// depth or gap, four relative points or the unnormalized perpendicular].
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() != 30 {
        return -1;
    }
    if p[0] == 3. {
        if !p[1..11].iter().all(|x| x.is_finite()) || p[7..11].iter().any(|&x| x < 0.) {
            return -1;
        }
        p[17] = rim_error(&p[1..]);
        return 1;
    }
    if !matches!(p[0], 0. | 1. | 2.)
        || !p[..14].iter().all(|x| x.is_finite())
        || [7, 8, 12, 13].iter().any(|&i| p[i] < 0.)
    {
        return -1;
    }
    let d = vec3(&p[1..]);
    let c = cross(vec3(&p[4..]), vec3(&p[9..]));
    let u = normalized(c);
    let a = Prism::read(&p[4..], u);
    let b = Prism::read(&p[9..], u);
    let gap = p[0] == 1.;
    if p[0] == 2. {
        p[17] = if parallel(c) {
            (a.height + b.height) * dot(&d, &b.axis).abs()
                + (a.radius + b.radius) * length(cross(d, b.axis))
        } else {
            a.reach(d) + b.reach(d)
        };
        return 1;
    }
    if gap {
        p[18..21].copy_from_slice(&c)
    }
    let out = &mut p[14..];
    let count = if parallel(c) {
        aligned(&a, &b, d, gap, out)
    } else {
        skew(&a, &b, d, gap, out)
    };
    count as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn contained_cap_and_separate_sides() {
        let mut p = [0.; 30];
        p[3] = 1.5;
        p[4..14].copy_from_slice(&[0., 0., -1., 0.5, 1., 0., 0., 1., 2., 1.]);
        assert_eq!(run(&mut p), 4);
        assert_eq!(p[17], 0.5);
        for q in p[18..].chunks_exact(3) {
            assert_eq!(q[2], 0.75);
            assert_eq!(q[0] * q[0] + q[1] * q[1], 0.25)
        }
        p[1] = 3.;
        assert_eq!(run(&mut p), 0);
        p[0] = 1.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[17], 0.5);
        p[7] = -1.;
        assert_eq!(run(&mut p), -1);
        assert_eq!(run(&mut p[..29]), -1);
    }
    #[test]
    fn crossing_parallel_phase_needs_subdivision() {
        let mut p = [0.; 30];
        p[0] = 3.;
        p[1] = 1e-6;
        p[4] = -1e-6;
        p[7] = 1.;
        p[10] = 2.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[17], f64::INFINITY);
        p[4] = p[1];
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[17], 0.);
    }
}
