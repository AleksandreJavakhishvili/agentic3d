//! Plan a common time grid for all contacts, travel stops and motor loads.
//! Input: dt, obstacle travel, motor step limit, CCD body count, three outputs,
//! then fixed body records followed by motor records. No heap allocation.
use super::{torque, vec3, PROPS};
use crate::{dot, LIMIT};
const BODY: usize = PROPS + 24;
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
        // Frobenius norm bounds the inverse inertia of an asymmetric assembly.
        let inverse = if mass[0] == 2. {
            mass[13..22].iter().fold(0_f64, |a, &b| libm::hypot(a, b))
        } else {
            mass[4].max(mass[5]).max(mass[6])
        };
        length(&moment) * inverse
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

pub fn run(p: &mut [f64]) -> i32 {
    if p.len() < 7 {
        return -1;
    }
    let (header, rows) = p.split_at_mut(7);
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
    if motors.len() % MOTOR != 0 || motors.len() / MOTOR > LIMIT {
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
    for m in motors.chunks_exact(MOTOR) {
        let rate = m[0].max(m[1].max(0.).sqrt());
        let count = (dt * rate / limit).ceil();
        if count > MAX {
            return -3;
        }
        requested = requested.max(count);
        if count > divisions && !settled(m, dt) {
            divisions = count;
        }
    }
    header[4] = minimum;
    header[5] = divisions;
    header[6] = f64::from(divisions < requested);
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bound_uses_inverse_tensor_and_both_velocity_samples() {
        let mut p = [0.; 7 + BODY];
        p[..4].copy_from_slice(&[1., 0., 1., 1.]);
        p[7] = 2.;
        p[7 + 12] = 1000.; // forward inertia must not enter the inverse norm
        p[7 + 13] = 3.;
        p[7 + 17] = 4.;
        let row = 7 + PROPS;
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
        let mut p = [0.; 7 + MOTOR];
        p[..4].copy_from_slice(&[1., 0., 1., 0.]);
        p[7] = 513.;
        assert_eq!(run(&mut p), -3);
        assert_eq!(run(&mut p[..8]), -1);
        p[3] = 0.5;
        assert_eq!(run(&mut p), -1);
    }
}
