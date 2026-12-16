//! Sequential joint projection across a world. Pause at the two coupled
//! refinement boundaries. Mount order is significant for shared bodies.
//! [body count, joint count, dt, completed passes, limit hit, failing joint]
//! then one repeat flag per joint (shared by group index), bodies and mounts.
//! Body: inertia[22], inverse mass, position, orientation, velocity, spin, enabled, pre-drift angular speed.
//! Mount: type, a, b, group, limited, low, high, two (offset, frame) pairs,
//! starting row count including axis (zero for inherited gaps), rows[6][22].
use super::{index, mount, pose, LIMIT, ROW};

const BODY: usize = 38;
const JOINT: usize = 22 + 6 * ROW;
const TOL: f64 = 1e-10;
const DRIFT: usize = 4;
const POSE: usize = 16;
const CAP: usize = 24;

fn hinge(x: f64, w: f64) -> f64 {
    if x == 0. {
        0.
    } else if w == 0. {
        std::f64::consts::PI
    } else {
        2. * libm::atan2(if w < 0. { -x } else { x }, w.abs())
    }
}

fn endpoint(dest: &mut [f64], body: &[f64], anchor: &[f64]) {
    dest[..23].copy_from_slice(&body[..23]);
    dest[23..27].copy_from_slice(&body[26..30]);
    dest[27..30].copy_from_slice(&body[23..26]);
    dest[30..33].copy_from_slice(&body[33..36]);
    dest[33..40].copy_from_slice(anchor);
}

mod refinement;
pub(crate) use refinement::run_v2;

fn geometry(
    j: &[f64],
    bodies: &[f64],
    a: usize,
    b: usize,
    geom: &mut [f64; 240],
) -> Result<(usize, f64), i32> {
    geom[0] = j[0];
    endpoint(&mut geom[1..], &bodies[a..], &j[7..14]);
    endpoint(&mut geom[41..], &bodies[b..], &j[14..21]);
    let status = mount::run(geom);
    if status != 0 {
        return Err(status);
    }
    let locks = geom[95] as usize;
    let value = if j[0] == 3. {
        geom[94]
    } else if j[4] == 1. {
        hinge(geom[90], geom[93])
    } else {
        0.
    };
    Ok((locks, value))
}
fn sweep(p: &mut [f64]) -> Result<i32, i32> {
    if p.len() < 6 {
        return Err(-1);
    }
    let n = index(p[0], LIMIT).filter(|&v| v >= 2).ok_or(-1)?;
    let m = index(p[1], LIMIT).filter(|&v| v > 0).ok_or(-1)?;
    let dt = p[2];
    let mut pass = index(p[3], POSE)
        .filter(|v| matches!(*v, 0 | DRIFT | POSE))
        .ok_or(-1)?;
    if !dt.is_finite() || dt < 0. || p.len() != 6 + m + n * BODY + m * JOINT {
        return Err(-1);
    }
    let (header, data) = p.split_at_mut(6);
    let (repeat, data) = data.split_at_mut(m);
    let (bodies, joints) = data.split_at_mut(n * BODY);
    if !bodies
        .chunks_exact(BODY)
        .all(|b| matches!(b[36], 0. | 1.) && b[37].is_finite() && b[37] >= 0.)
    {
        return Err(-1);
    }
    if pass == 0 {
        repeat.fill(0.);
        if dt > 0. {
            // Each component points to its first mount. Only a shared
            // component can be displaced again by a later mount.
            for (i, j) in joints.chunks_exact(JOINT).enumerate() {
                let group = index(j[3], m - 1).ok_or(-1)?;
                if group != i {
                    repeat[group] = 1.
                }
            }
        }
    } else if !repeat.iter().all(|v| matches!(*v, 0. | 1.)) {
        return Err(-1);
    }
    header[4] = 0.;
    let mut geom = [0.; 240];
    let mut correction = [0.; 174];
    loop {
        let mut peak = 0f64;
        for (i, j) in joints.chunks_exact(JOINT).enumerate() {
            header[5] = i as f64;
            let a = index(j[1], n - 1).ok_or(-1)? * BODY;
            let b = index(j[2], n - 1).ok_or(-1)? * BODY;
            let group = index(j[3], m - 1).ok_or(-1)?;
            if a == b
                || !matches!(j[4], 0. | 1.)
                || (j[4] == 1.
                    && (!matches!(j[0], 2. | 3.)
                        || !j[5].is_finite()
                        || !j[6].is_finite()
                        || j[5] > j[6]))
            {
                return Err(-1);
            }
            if pass == 0 && (j[21] == 0. || bodies[a + 37].max(bodies[b + 37]) * dt >= 0.25) {
                repeat[group] = 0.;
            }
            if bodies[a + 36] == 0. || bodies[b + 36] == 0. {
                repeat[group] = 0.;
                continue;
            }
            let (locks, value) = geometry(j, bodies, a, b, &mut geom)?;
            for k in 0..locks {
                correction[10 + k] = geom[228 + 2 * k];
            }
            // Recheck the actual final configuration. A correction on the last
            // allowed pass can have resolved its own pre-correction residual.
            if pass == CAP {
                if correction[10..10 + locks].iter().any(|x| x.abs() > TOL)
                    || (j[4] == 1. && (value - value.clamp(j[5], j[6])).abs() > TOL)
                {
                    header[4] = 1.;
                    return Ok(0);
                }
                continue;
            }
            let drift =
                dt > 0. && j[21] != 0. && (pass == 0 || (pass < POSE && repeat[group] == 1.));
            let rows = locks + usize::from(matches!(j[0], 2. | 3.));
            if drift && j[21] != rows as f64 {
                return Err(-1);
            }
            correction[..8].copy_from_slice(&[
                geom[95],
                bodies[a + 22],
                bodies[b + 22],
                if drift { dt } else { 0. },
                j[4],
                value,
                j[5],
                j[6],
            ]);
            for (body, pose, speed) in [(a, 16, 30), (b, 23, 36)] {
                correction[pose..pose + 7].copy_from_slice(&bodies[body + 23..body + 30]);
                correction[speed..speed + 6].copy_from_slice(&bodies[body + 30..body + 36]);
            }
            let end = 42 + locks * ROW;
            correction[42..end].copy_from_slice(if drift {
                &j[22..22 + locks * ROW]
            } else {
                &geom[96..96 + locks * ROW]
            });
            if j[4] == 1. {
                // Travel limits always follow the current axis, including during drift.
                let axis = 96 + locks * ROW;
                correction[end..end + ROW].copy_from_slice(&geom[axis..axis + ROW]);
            }
            if pose::project(&mut correction) != 0 {
                return Err(-5);
            }
            for (body, pose, speed) in [(a, 16, 30), (b, 23, 36)] {
                if bodies[body + 22] != 0. {
                    bodies[body + 23..body + 30].copy_from_slice(&correction[pose..pose + 7]);
                    bodies[body + 30..body + 36].copy_from_slice(&correction[speed..speed + 6]);
                }
            }
            if correction[9] != 0. {
                repeat[group] = 0.
            }
            peak = peak.max(correction[8]);
        }
        if pass == CAP {
            return Ok(0);
        }
        pass += 1;
        header[3] = pass as f64;
        if peak < TOL {
            return Ok(0);
        }
        if pass == DRIFT && dt > 0. && repeat.contains(&1.) {
            return Ok(1);
        }
        if pass == POSE && m > 1 {
            return Ok(2);
        }
    }
}

pub(crate) fn run(p: &mut [f64]) -> i32 {
    sweep(p).unwrap_or_else(|code| code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unequal_masses_keep_center_and_balance_drift_impulses() {
        // Two ball anchors at the centers. With a drift interval h, the
        // change in each speed equals the corresponding displacement / h.
        const A: usize = 7;
        const B: usize = A + BODY;
        const J: usize = B + BODY;
        for mass in [0.125, 1., 3., 1000.] {
            for dt in [0., 0.01, 0.25] {
                let mut p = [0.; J + JOINT];
                p[..3].copy_from_slice(&[2., 1., dt]);
                for at in [A, B] {
                    p[at + 29] = 1.;
                    p[at + 36] = 1.;
                }
                p[A + 22] = 1. / mass;
                p[B + 22] = 1.;
                p[A + 23] = -4.;
                p[B + 23] = 6.;
                p[J + 2] = 1.;
                p[J + 13] = 1.;
                p[J + 20] = 1.;
                p[J + 21] = 3.;
                for axis in 0..3 {
                    let r = J + 22 + ROW * axis;
                    p[r + axis] = 1.;
                    p[r + 9 + axis] = 1.;
                    p[r + 18] = 1. + 1. / mass;
                }
                assert_eq!(run(&mut p), 0);
                assert_eq!(p[3], 2.);
                assert_eq!(p[4], 0.);
                let center = (6. - 4. * mass) / (1. + mass);
                for (at, initial) in [(A, -4.), (B, 6.)] {
                    assert!((p[at + 23] - center).abs() < 1e-12);
                    let expected = if dt > 0. { (center - initial) / dt } else { 0. };
                    assert!((p[at + 30] - expected).abs() < 1e-10);
                }
                assert!((mass * p[A + 30] + p[B + 30]).abs() < 1e-10);
            }
        }
    }

    #[test]
    fn twist_uses_the_same_branch_for_either_quaternion_sign() {
        assert_eq!(hinge(0., 0.), 0.);
        assert_eq!(hinge(-1., 0.), std::f64::consts::PI);
        for angle in [-3.1_f64, -1., -1e-10, 0., 0.25, 2.9] {
            let (x, w) = (angle / 2.).sin_cos();
            assert_eq!(hinge(x, w), hinge(-x, -w));
            assert!((hinge(x, w) - angle).abs() < 1e-14);
        }
    }
}
