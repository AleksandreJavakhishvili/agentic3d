//! Temporary motor velocities for CCD probes and actual drift. The saved
//! impulse is world angular momentum for free bodies, spin for locked axes.
//! Predict and restore share a fixed packet, with no persistent global state.
use super::{acceleration, drive, index, push, speed, LIMIT, ROW, STATE};
use crate::{
    geometry::{norm2, quat, sub, vec3},
    motion::{momentum, torque, PROPS},
};

const HEADER: usize = 5; // bodies, motors, dt, command (0 predict, 1 restore), pending dt
const BODY: usize = PROPS + 12; // inertia, inverse mass, enabled, orientation, acceleration, moment
const MOTOR: usize = 10 + ROW; // endpoints, mode, damping, effort, target, coordinate, limit flag and bounds
const SAVED: usize = 9; // original velocity and spin, predicted angular impulse

fn free(body: &[f64]) -> bool {
    body[0] != 3. && vec3(&body[1..]) == [0.; 3]
}

fn predict(m: &[f64], h: f64, props: &[f64], velocities: &mut [f64]) -> Option<()> {
    let n = props.len() / BODY;
    let a = index(m[0], n)?.checked_sub(1)?;
    let b = index(m[1], n)?.checked_sub(1)?;
    let (first, second) = (&props[BODY * a..], &props[BODY * b..]);
    if a == b {
        return None;
    }
    if first[23] == 0. || second[23] == 0. {
        return Some(());
    }
    let r = &m[10..];
    let diagonal = r[18];
    let (damping, effort, target) = (m[3], m[4], m[5]);
    if !matches!(m[2], 0. | 1.)
        || damping < 0.
        || effort < 0.
        || diagonal <= 0.
        || !matches!(m[7], 0. | 1.)
        || (m[7] != 0. && m[8] > m[9])
    {
        return None;
    }
    let v = speed(r, &velocities[6 * a..], &velocities[6 * b..]);
    let acc = acceleration(r, &first[28..], &second[28..]);
    let load = h * acc;
    let mut change = if m[2] == 1. {
        drive::integrate(h, target - v, damping, acc, effort * diagonal).drift
    } else {
        // Free motion already includes half of the external kick.
        let gain = h * damping;
        let cap = effort * h * diagonal;
        let drive = gain * (target - v - load) / (1. + gain);
        if drive.abs() >= cap {
            cap.copysign(drive) / 2.
        } else {
            (drive + load / 2.).clamp(-cap / 2., cap / 2.)
        }
    };
    if m[7] != 0. {
        let drift = v + load / 2.;
        change = change.clamp(
            ((m[8] - m[6]) / h - drift).min(0.),
            ((m[9] - m[6]) / h - drift).max(0.),
        );
    }
    // Later drives sharing either endpoint see the updated speed.
    let meta = [m[0], m[1], first[22], second[22]];
    push(r, change / diagonal, &meta, &mut [0.; STATE], velocities);
    Some(())
}

fn solve(packet: &mut [f64]) -> Option<()> {
    let (header, data) = packet.split_at_mut_checked(HEADER)?;
    let n = index(header[0], 2 * LIMIT)?;
    let motors = index(header[1], LIMIT)?;
    let h = header[2];
    let restore = index(header[3], 1)? == 1;
    if data.len() != n * (BODY + 6 + SAVED) + motors * MOTOR
        || !packet_finite(header)
        || !packet_finite(data)
        || h < 0.
    {
        return None;
    }
    let (props, rest) = data.split_at_mut(BODY * n);
    let (vel, rest) = rest.split_at_mut(6 * n);
    let (saved, drives) = rest.split_at_mut(SAVED * n);
    if props
        .chunks_exact(BODY)
        .any(|b| b[22] < 0. || !matches!(b[23], 0. | 1.))
    {
        return None;
    }
    if restore {
        if header[4] <= 0. || (h > 0. && h != header[4]) {
            return None;
        }
        for ((b, v), s) in props
            .chunks_exact(BODY)
            .zip(vel.chunks_exact_mut(6))
            .zip(saved.chunks_exact(SAVED))
        {
            if b[22] == 0. || b[23] == 0. {
                continue;
            }
            if h == 0. {
                v.copy_from_slice(&s[..6]);
                continue;
            }
            for k in 0..3 {
                v[k] = s[k] + h * b[28 + k];
            }
            let impulse = vec3(&s[6..]);
            if norm2(impulse) > 0. {
                let delta = if free(b) {
                    torque(b, quat(&b[24..]), impulse)
                } else {
                    impulse
                };
                for k in 0..3 {
                    v[3 + k] -= delta[k];
                }
            }
        }
        header[4] = 0.;
    } else {
        if h == 0. || header[4] != 0. {
            return None;
        }
        for (s, v) in saved.chunks_exact_mut(SAVED).zip(vel.chunks_exact(6)) {
            s[..6].copy_from_slice(v);
        }
        for m in drives.chunks_exact(MOTOR) {
            predict(m, h, props, vel)?;
        }
        for ((b, v), s) in props
            .chunks_exact(BODY)
            .zip(vel.chunks_exact(6))
            .zip(saved.chunks_exact_mut(SAVED))
        {
            if b[22] == 0. || b[23] == 0. {
                continue;
            }
            let delta = sub(vec3(&v[3..]), vec3(&s[3..]));
            let impulse = if free(b) && norm2(delta) > 0. {
                momentum(b, quat(&b[24..]), delta)
            } else {
                delta
            };
            s[6..].copy_from_slice(&impulse);
        }
        header[4] = h;
    }
    (packet_finite(vel) && packet_finite(saved)).then_some(())
}
fn packet_finite(p: &[f64]) -> bool {
    p.iter().all(|v| v.is_finite())
}
pub(crate) fn run(packet: &mut [f64]) -> i32 {
    if solve(packet).is_some() {
        0
    } else {
        -1
    }
}
