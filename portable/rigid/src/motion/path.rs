//! Kinematic colliders. Prepare one shortest-arc path per tick. Evaluate
//! the same path during a live substep or a single-body collision probe.
//! Row: local center, sweep radius, live center and initial orientation,
//! target pivot and orientation, pivot origin, spin, sweep distance,
//! sampled center, output orientation, velocity and travel.
use super::{add, dot, multiply, normalize, rotate, turn, vec3, LIMIT, Q, V};

const ROW: usize = 38;
fn norm(v: V) -> f64 {
    dot(&v, &v).sqrt()
}
fn quat(v: &[f64]) -> Q {
    [v[0], v[1], v[2], v[3]]
}

fn prepare(r: &mut [f64], dt: f64) {
    let offset = vec3(r);
    let start = vec3(&r[4..]);
    let q = quat(&r[7..]);
    let target = quat(&r[14..]);
    let [x, y, z, w] = q;
    let delta = multiply(target, [-x, -y, -z, w]);
    let axis = vec3(&delta);
    let length = norm(axis);
    let angle = 2. * libm::atan2(length, delta[3].abs());
    let speed = if delta[3] < 0. {
        -angle / dt
    } else {
        angle / dt
    };
    let spin = if length == 0. {
        [0.; 3]
    } else {
        axis.map(|x| x * (1. / length) * speed)
    };
    let end = add(vec3(&r[11..]), rotate(target, offset), 1.);
    let origin = add(start, rotate(q, offset), -1.);
    r[18..21].copy_from_slice(&origin);
    r[21..24].copy_from_slice(&spin);
    r[24] = norm(add(start, end, -1.)) + angle * r[3];
}
fn sample(r: &mut [f64], dt: f64, u: f64, commit: bool) {
    let start = quat(&r[7..]);
    let spin = vec3(&r[21..]);
    // Preserve the exact authored quaternion sign at the endpoint.
    let q = if u == 1. {
        quat(&r[14..])
    } else if spin == [0.; 3] || u == 0. {
        start
    } else {
        normalize(turn(start, spin, dt * u))
    };
    let [x, y, z] = rotate(q, vec3(r));
    let [a, b, c] = spin;
    let origin = vec3(&r[18..]);
    let delta = add(vec3(&r[11..]), origin, -1.);
    let center = add(add(origin, delta, u), [x, y, z], 1.);
    let travel = add(center, vec3(&r[4..]), -1.);
    // A selected row is a speculative sample. Only the live batch
    // advances the origin for the next substep's displacement.
    if commit {
        r[4..7].copy_from_slice(&center);
    }
    let velocity = add(
        delta.map(|d| d * (1. / dt)),
        [b * z - c * y, c * x - a * z, a * y - b * x],
        1.,
    );
    r[25..28].copy_from_slice(&center);
    r[28..32].copy_from_slice(&q);
    r[32..35].copy_from_slice(&velocity);
    r[35..38].copy_from_slice(&travel);
}
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() < 3 {
        return -1;
    }
    let (dt, u, index) = (p[0], p[1], p[2]);
    let rows = &mut p[3..];
    let n = rows.len() / ROW;
    if n > LIMIT
        || n * ROW != rows.len()
        || !dt.is_finite()
        || dt <= 0.
        || (u != -1. && !(0.0..=1.).contains(&u))
        || index.fract() != 0.
        || index < -1.
        || index >= n as f64
    {
        return -1;
    }
    let selected = if index < 0. {
        rows
    } else {
        let at = index as usize * ROW;
        &mut rows[at..at + ROW]
    };
    for r in selected.chunks_exact_mut(ROW) {
        if u == -1. {
            prepare(r, dt)
        } else {
            sample(r, dt, u, index < 0.)
        }
        if !r.iter().all(|x| x.is_finite()) {
            return -1;
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn probes_do_not_advance_a_live_arc() {
        let mut p = [0.; 3 + ROW];
        p[..3].copy_from_slice(&[1., -1., -1.]);
        let r = &mut p[3..];
        r[0] = 2.;
        r[3] = 3.;
        r[4] = 2.;
        r[10] = 1.;
        r[11] = 4.;
        r[16] = 1.; // half turn about z
        assert_eq!(run(&mut p), 0);
        let pi = std::f64::consts::PI;
        assert_eq!(p[3 + 24], 3. * pi);
        p[1] = 0.5;
        assert_eq!(run(&mut p), 0);
        let r = &p[3..];
        assert!((r[25] - 2.).abs() < 1e-14 && (r[26] - 2.).abs() < 1e-14);
        assert!((r[32] - (4. - 2. * pi)).abs() < 1e-14);
        p[1] = 0.875;
        p[2] = 0.;
        assert_eq!(run(&mut p), 0);
        p[1] = 1.;
        p[2] = -1.;
        assert_eq!(run(&mut p), 0);
        assert!((p[3 + 36] + 2.).abs() < 1e-14);
        assert_eq!(&p[3 + 28..3 + 32], &[0., 0., 1., 0.]);
    }
    #[test]
    fn rejects_invalid_dimensions_and_samples() {
        let mut p = [0.; 3 + ROW];
        for (dt, u, i) in [
            (0., 0., 0.),
            (1., 1.1, 0.),
            (1., 0., 0.1),
            (1., 0., 1.),
            (1., f64::NAN, 0.),
        ] {
            p[..3].copy_from_slice(&[dt, u, i]);
            assert_eq!(run(&mut p), -1);
        }
        assert_eq!(run(&mut p[1..]), -1);
    }
}
