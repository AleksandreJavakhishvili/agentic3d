//! Plan a common time grid for all contacts, travel stops and motor loads.
//! Input: dt, obstacle travel, motor step limit, CCD body count, three outputs,
//! then command, hit fraction, base duration, start, grid boundary, ordinal,
//! end, duration and normalized end. Fixed body and motor records follow.
//! Times are in grid cells except base and duration (seconds).
use super::{torque, vec3, PROPS};
use crate::{dot, LIMIT};
pub(crate) const HEADER: usize = 16;
pub(crate) const BODY: usize = PROPS + 24;
const MOTOR: usize = 12;
const MAX: f64 = 512.;

fn length(p: &[f64]) -> f64 {
    let v = vec3(p);
    dot(&v, &v).sqrt()
}

fn travel(row: &[f64], dt: f64) -> f64 {
    let (mass, s) = row.split_at(PROPS);
    let radius = s[1]; // zero for spheres
    let moment = vec3(&s[9..]);
    let angular = if radius == 0. || moment == [0.; 3] || mass[0] == 3. {
        0.
    } else if vec3(&mass[1..]) != [0.; 3] {
        length(&torque(mass, s[5..9].try_into().unwrap(), moment))
    } else {
        length(&moment) * super::bounds::inverse_bound(mass)
    };
    let distance = |velocity: &[f64]| {
        let spin = length(&velocity[3..]) + angular * dt;
        (length(velocity) + spin * radius + length(&s[2..]) * dt) * dt
    };
    // Braking predictions must never weaken the initial bound.
    distance(&s[12..]).max(distance(&s[18..]))
}

fn settled(m: &[f64], dt: f64) -> bool {
    let [damping, stiffness, tolerance, speed, target, value, acceleration, capacity, hinge, limits, low, high] =
        <[f64; MOTOR]>::try_from(m).unwrap();
    if tolerance < 0. {
        return false;
    }
    if stiffness >= 0. {
        // At a turning point the speed can vanish far from equilibrium.
        if libm::hypot(speed, stiffness.sqrt() * (target - value)) > tolerance {
            return false;
        }
    } else if damping <= 0.
        || (acceleration != 0. && acceleration.abs() + damping * tolerance >= capacity)
        || (speed - (target + acceleration / damping)).abs() > tolerance
    {
        return false;
    }
    let reach = (speed.abs() + tolerance) * dt;
    (hinge == 0. || reach <= 0.75)
        && (limits == 0. || (value - reach > low && value + reach < high))
}

// Prepare a complete cell or the unconsumed tail after an impact.
// The host can shorten this proposal once, then advance from its exact end.
fn propose(h: &mut [f64], start: f64, ordinal: f64) -> i32 {
    if ordinal > MAX {
        return -2;
    }
    let boundary = start.floor() + 1.;
    let duration = h[9] * (boundary - start);
    if duration <= 0. || !duration.is_finite() {
        return -2;
    }
    h[10..16].copy_from_slice(&[start, boundary, ordinal, boundary, duration, 0.]);
    h[15] = boundary / h[5];
    0
}

fn resume(h: &mut [f64]) -> i32 {
    let (count, start, boundary, ordinal, end) = (h[5], h[10], h[11], h[12], h[13]);
    if !h.iter().all(|v| v.is_finite())
        || !(1. ..=MAX).contains(&count)
        || count.fract() != 0.
        || !(1. ..=MAX).contains(&ordinal)
        || ordinal.fract() != 0.
        || start < 0.
        || boundary != start.floor() + 1.
        || boundary > count
        || end <= start
        || end > boundary
        || h[9] <= 0.
        || h[9] != h[0] / count
    {
        return -1;
    }
    match h[7] {
        1. if end == boundary && (0. ..=1.).contains(&h[8]) => {
            let hit = if h[8] == 1. {
                boundary
            } else {
                start + (boundary - start) * h[8]
            };
            let duration = h[9] * (hit - start);
            if hit <= start || duration <= 0. {
                return -2;
            }
            h[13] = hit;
            h[14] = duration;
            h[15] = hit / count;
            0
        }
        2. if end == count => 1,
        2. => propose(h, end, ordinal + 1.),
        _ => -1,
    }
}

pub fn run(p: &mut [f64]) -> i32 {
    schedule(p, MOTOR)
}

// A live sample appends the drive row, two endpoint velocities and loads.
pub fn run_v3(p: &mut [f64]) -> i32 {
    schedule(p, MOTOR + 22 + 12 + 12)
}
fn schedule(p: &mut [f64], stride: usize) -> i32 {
    if p.len() < HEADER {
        return -1;
    }
    let (header, rows) = p.split_at_mut(HEADER);
    if header[7] != 0. {
        return resume(header);
    }
    let (dt, obstacle, limit, n) = (header[0], header[1], header[2], header[3] as usize);
    if !header[..4].iter().chain(rows.iter()).all(|x| x.is_finite())
        || dt <= 0.
        || obstacle < 0.
        || limit <= 0.
        || n > LIMIT
        || n as f64 != header[3]
        || rows.len() < n * BODY
    {
        return -1;
    }
    let (bodies, motors) = rows.split_at(n * BODY);
    if motors.len() % stride != 0 || motors.len() / stride > LIMIT {
        return -1;
    }
    let mut minimum = 1_f64;
    for b in bodies.chunks_exact(BODY) {
        let size = b[PROPS];
        if size == 0. {
            continue;
        } // disabled
        if size < 0. || b[PROPS + 1] < 0. {
            return -1;
        }
        let count = ((travel(b, dt) + obstacle) / (0.35 * size)).ceil();
        if !count.is_finite() || count > MAX {
            return -2;
        }
        minimum = minimum.max(count);
    }
    let mut divisions = minimum;
    let mut requested = minimum;
    for m in motors.chunks_exact(stride) {
        let rate = m[0].max(m[1].max(0.).sqrt());
        let count = (dt * rate / limit).ceil();
        if count > MAX {
            return -3;
        }
        requested = requested.max(count);
        if count <= divisions {
            continue;
        }
        let mut sample = [0.; MOTOR];
        sample.copy_from_slice(&m[..MOTOR]);
        if stride != MOTOR && sample[2] >= 0. {
            let axis = &m[MOTOR..];
            if axis[18] <= 0. {
                return -1;
            }
            sample[3] = crate::joint::speed(axis, &axis[22..], &axis[28..]);
            if sample[6] != 0. {
                sample[6] = crate::joint::acceleration(axis, &axis[34..], &axis[40..]);
            }
            sample[7] *= axis[18];
        }
        if !settled(&sample, dt) {
            divisions = count;
        }
    }
    header[4] = minimum;
    header[5] = divisions;
    header[6] = f64::from(divisions < requested);
    header[8] = 1.;
    header[9] = dt / divisions;
    propose(header, 0., 1.)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bound_uses_inverse_tensor_and_both_velocity_samples() {
        let mut p = [0.; HEADER + BODY];
        p[..4].copy_from_slice(&[1., 0., 1., 1.]);
        p[HEADER] = 2.;
        p[HEADER + 12] = 1000.; // forward inertia must not enter the inverse norm
        p[HEADER + 13] = 3.;
        p[HEADER + 17] = 4.;
        let row = HEADER + PROPS;
        p[row] = 10.;
        p[row + 1] = 2.;
        p[row + 9] = 1.;
        p[row + 12] = 2.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[5], 4.);
        p[row + 18] = 5.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[5], 5.);
        p[row] = 0.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[5], 1.);
    }

    #[test]
    fn rejects_bad_layout_and_excess_steps_even_if_settled() {
        let mut p = [0.; HEADER + MOTOR];
        p[..4].copy_from_slice(&[1., 0., 1., 0.]);
        p[HEADER] = 513.;
        assert_eq!(run(&mut p), -3);
        assert_eq!(run(&mut p[..HEADER + 1]), -1);
        p[3] = 0.5;
        assert_eq!(run(&mut p), -1);
    }

    #[test]
    fn subdivision_budget_includes_impact_tails_and_resets_per_tick() {
        let mut p = [0.; HEADER + MOTOR];
        p[..4].copy_from_slice(&[1., 0., 1., 0.]);
        p[HEADER] = 512.;
        p[HEADER + 2] = -1.;
        for split in [true, false] {
            p[7] = 0.;
            assert_eq!(run(&mut p), 0);
            if split {
                p[7] = 1.;
                p[8] = 0.5;
                assert_eq!(run(&mut p), 0);
            }
            p[7] = 2.;
            for i in 2..=512 {
                assert_eq!(run(&mut p), 0);
                assert_eq!(p[12], i as f64);
            }
            assert_eq!(run(&mut p), if split { -2 } else { 1 });
        }
    }

    #[test]
    fn reject_stalled_or_invalid_proposals_without_changing_interval() {
        let mut p = [0.; HEADER];
        p[..4].copy_from_slice(&[1., 0., 1., 0.]);
        assert_eq!(run(&mut p), 0);
        p[7] = 1.;
        for fraction in [f64::NAN, -1., 1.01, 0.] {
            p[8] = fraction;
            assert_eq!(run(&mut p), if fraction == 0. { -2 } else { -1 });
            assert_eq!(p[13], 1.);
        }
        p[8] = 0.5;
        assert_eq!(run(&mut p), 0);
        assert_eq!(run(&mut p), -1);
        p[7] = 2.;
        assert_eq!(run(&mut p), 0);
        p[7] = 1.;
        p[8] = f64::EPSILON / 4.;
        assert_eq!(run(&mut p), -2);
        assert_eq!(p[13], 1.);
    }
}
