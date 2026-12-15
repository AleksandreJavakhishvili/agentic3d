//! Joint position repair and curvature impulses. Positions are in world
//! space, so increments premultiply the body's local-to-world rotation.
use super::{mount, push, ROW, STATE};
use crate::geometry::{add, length, multiply, scale, vec3, V};
use crate::motion::normalize;

fn correct(p: &mut [f64], linear: V, angular: V, factor: f64) {
    if factor == 0. {
        return;
    }
    let pos = add(vec3(p), linear, factor);
    p[..3].copy_from_slice(&pos);
    let angle = length(angular);
    if angle == 0. {
        return;
    }
    let (sin, cos) = libm::sincos(0.5 * angle.min(0.5));
    let [x, y, z] = scale(scale(angular, 1. / angle), sin);
    let q = normalize(multiply([x, y, z, cos], p[3..7].try_into().unwrap()));
    p[3..7].copy_from_slice(&q);
}

fn solve(r: &[f64], error: f64, mass: f64, delta: &mut [f64; 9]) -> f64 {
    let impulse = -(error + mount::project(r, delta, mass)) / r[18];
    for k in 0..9 {
        delta[k] += r[9 + k] * impulse;
    }
    impulse
}

fn valid(p: &[f64]) -> bool {
    p.iter().all(|x| x.is_finite()) && p[3..7].iter().any(|&x| x != 0.)
}

// 16 header values, two poses, two velocities, up to six rows.
// The caller chooses drift-start rows for locks and current rows for stops.
pub(crate) fn project(p: &mut [f64]) -> i32 {
    if p.len() != 42 + 6 * ROW
        || !matches!(p[0], 2. | 3. | 4. | 5. | 6.)
        || !matches!(p[4], 0. | 1.)
    {
        return -1;
    }
    let n = p[0] as usize;
    let limit = p[4] == 1.;
    let used = n + usize::from(limit);
    if used > 6
        || !p[..4].iter().all(|x| x.is_finite() && *x >= 0.)
        || (limit && (p[6] > p[7] || !p[5..8].iter().all(|v| v.is_finite())))
        || !valid(&p[16..23])
        || !valid(&p[23..30])
    {
        return -1;
    }
    let meta = [1., 2., p[1], p[2]];
    let mass = p[1] + p[2];
    let mut result: [f64; 26] = p[16..42].try_into().unwrap();
    let mut delta = [0.; 9];
    let mut peak = 0f64;
    let mut stop = false;
    for (i, r) in p[42..42 + used * ROW].chunks_exact(ROW).enumerate() {
        if !r.iter().all(|x| x.is_finite()) || r[18] <= 0. {
            return -1;
        }
        let error = if i < n {
            p[10 + i]
        } else {
            let predicted = p[5] + mount::project(r, &delta, mass);
            if !predicted.is_finite() {
                return -1;
            }
            if predicted >= p[6] && predicted <= p[7] {
                break;
            }
            stop = true;
            p[5] - predicted.clamp(p[6], p[7])
        };
        peak = peak.max(error.abs());
        let impulse = solve(r, error, mass, &mut delta);
        if i < n && p[3] > 0. {
            push(
                r,
                impulse / p[3],
                &meta,
                &mut [0.; STATE],
                &mut result[14..],
            );
        }
    }
    if !delta.iter().all(|x| x.is_finite()) {
        return -1;
    }
    correct(&mut result[..7], vec3(&delta), vec3(&delta[3..]), -p[1]);
    correct(&mut result[7..14], vec3(&delta), vec3(&delta[6..]), p[2]);
    if !valid(&result[..7]) || !valid(&result[7..]) {
        return -1;
    }
    p[8] = peak;
    p[9] = f64::from(stop);
    p[16..42].copy_from_slice(&result);
    0
}

// Coupled solution. Reject a clipped drift as a unit so the caller can
// fall back to sequential passes without changing any body.
pub(crate) fn displace(p: &mut [f64]) -> i32 {
    if p.len() < 20 || (p.len() - 1) % 19 != 0 || !p[0].is_finite() || p[0] < 0. {
        return -1;
    }
    let h = p[0];
    for body in p[1..].chunks_exact_mut(19) {
        if !valid(body) {
            return -1;
        }
        let spin = vec3(&body[16..]);
        if h > 0. {
            if super::dot(&spin, &spin) > 0.25 {
                return -2;
            }
            for k in 7..13 {
                body[k] += body[k + 6] * (1. / h)
            }
        }
        let shift = vec3(&body[13..]);
        correct(body, shift, spin, 1.);
        if !valid(body) {
            return -1;
        }
    }
    0
}
