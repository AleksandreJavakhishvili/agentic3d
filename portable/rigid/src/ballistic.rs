//! Independent center trajectory under constant acceleration. No collision
//! queries or solver state. The optional plane constrains center position.
use crate::{
    dot,
    geometry::{add, length, scale, sub, vec3, V},
};

// Height above a frictionless plane after the first collision. Subsequent
// flight durations form a geometric series. Invert its partial sum directly
// so many short bounces and finite-time settling take constant work.
fn rebound(t: f64, incident: f64, g: f64, e: f64) -> f64 {
    let period = 2. * incident * e / g;
    if period == 0. {
        return 0.;
    }
    let (flight, elapsed) = if e == 1. {
        (period, t % period)
    } else {
        let fraction = t * (1. - e) / period;
        if fraction >= 1. {
            return 0.;
        }
        let log_e = libm::log(e);
        let n = libm::floor(libm::log1p(-fraction) / log_e);
        let elapsed = t + period * libm::expm1(n * log_e) / (1. - e);
        (period * libm::exp(n * log_e), elapsed)
    };
    0.5 * g * elapsed.max(0.) * (flight - elapsed).max(0.)
}

fn expected(p: V, v: V, a: V, t: f64, plane: &[f64]) -> Option<V> {
    let free = add(add(p, v, t), a, 0.5 * t * t);
    if plane[0] == 0. {
        return Some(free);
    }
    let normal = vec3(&plane[1..]);
    let size = length(normal);
    if plane[0] != 1. || size <= 1e-12 || !size.is_finite() {
        return None;
    }
    let n = scale(normal, 1. / size);
    let e = plane[5];
    let g = -dot(&a, &n);
    let h = dot(&p, &n) - plane[4];
    if g <= 0. || h < -1e-7 || !(0. ..=1.).contains(&e) {
        return None;
    }
    let u = dot(&v, &n);
    let incident = (u * u + 2. * g * h.max(0.)).sqrt();
    // Avoid cancellation for a fast downward launch near the plane.
    let first = if u < 0. {
        2. * h.max(0.) / (incident - u)
    } else {
        (incident + u) / g
    };
    if t < first {
        return Some(free);
    }
    let z = rebound(t - first, incident, g, e);
    let tangent = |x: V| add(x, n, -dot(&x, &n));
    Some(add(
        add(add(tangent(p), tangent(v), t), tangent(a), 0.5 * t * t),
        n,
        plane[4] + z,
    ))
}

// [time, initial center, initial velocity, gravity, plane enabled, normal,
// center offset, restitution, measured center, expected center, error]
pub fn run(row: &mut [f64]) -> i32 {
    if row.len() != 23 || row[0] < 0. || !row[..19].iter().all(|v| v.is_finite()) {
        return -1;
    }
    let Some(center) = expected(
        vec3(&row[1..]),
        vec3(&row[4..]),
        vec3(&row[7..]),
        row[0],
        &row[10..],
    ) else {
        return -1;
    };
    let error = length(sub(center, vec3(&row[16..])));
    if !error.is_finite() {
        return -1;
    }
    row[19..22].copy_from_slice(&center);
    row[22] = error;
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn flight_times_match_explicit_impacts() {
        for e in [0.1, 0.6, 0.99, 1. - 1e-12, 1.] {
            let mut speed = 20. * e;
            let mut start = 0.;
            for _ in 0..50 {
                let half = speed / 10.;
                let apex = rebound(start + half, 20., 10., e);
                assert!((apex - speed * half / 2.).abs() < 1e-9);
                start += 2. * half;
                speed *= e;
            }
        }
        assert_eq!(rebound(4., 20., 10., 0.5), 0.);
        assert_eq!(rebound(1., 20., 10., 0.), 0.);
    }
    #[test]
    fn inclined_plane_keeps_tangent_acceleration() {
        let p = [0., 0., 0.];
        let a = [0., 0., -10.];
        let plane = [1., 0., 1., 1., 0., 0.];
        let end = expected(p, p, a, 2., &plane).unwrap();
        assert!(length(sub(end, [0., 10., -10.])) < 1e-10);
        assert!(expected(p, p, p, 2., &plane).is_none());
    }
}
