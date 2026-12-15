//! Implicit ray suspension and grip-limited tire impulses. All wheels share
//! endpoint velocities, including wheels on other cars resting on the same body.
use super::{apply, endpoints, speed};
use crate::{hypot, LIMIT};

// Each wheel has three standard 22-word impulse axes. Slots 19..22 store
// normal mass/gain/bias, rolling mass/drive/brake, lateral mass/grip/reserved.
// 66..70 accumulates impulses and returns loads in N and wheel angle in radians.
// 70..85 carries suspension, surface, drive and control inputs. The first
// four of these slots return compression and force in solver units.
const ROW: usize = 85;

pub fn run(p: &mut [f64]) -> i32 {
    let Some(([count, size], data)) = p.split_first_chunk_mut::<2>() else {
        return -1;
    };
    let (n, m) = (*count as usize, *size as usize);
    if n > LIMIT
        || m > 2 * n
        || *count != n as f64
        || *size != m as f64
        || data.len() < ROW * n + 6 * m
    {
        return -1;
    }
    let (rows, tail) = data.split_at_mut(ROW * n);
    let bodies = &mut tail[..6 * m];
    if !bodies.iter().all(|v| v.is_finite()) {
        return -1;
    }
    for row in rows.chunks_exact_mut(ROW) {
        let [dt,rest,radius,distance,cosine,damping,stiffness,grip,friction,throttle,drive,powered,brake,brake_force,wheels]:[f64;15]=row[70..].try_into().unwrap();
        if !row[..66].iter().chain(&row[70..]).all(|v| v.is_finite())
            || row[0] == row[1]
            || row[..2]
                .iter()
                .any(|&id| id < 1. || id > m as f64 || id.fract() != 0.)
            || row[19] <= 0.
            || row[41] <= 0.
            || row[63] <= 0.
            || dt <= 0.
            || rest <= 0.
            || radius <= 0.
            || distance < 0.
            || cosine <= 1e-4
            || damping < 0.
            || stiffness <= 0.
            || grip < 0.
            || friction < 0.
            || throttle.abs() > 1.
            || drive < 0.
            || powered < 0.
            || powered > wheels
            || !(0. ..=1.).contains(&brake)
            || brake_force < 0.
            || wheels < 1.
        {
            return -1;
        }
        let compression = (rest + radius - distance).clamp(0., rest);
        row[20] = dt * (damping + dt * stiffness) / cosine;
        row[21] = dt * stiffness * compression;
        row[42] = if powered > 0. {
            throttle * drive * 1000. * dt / powered
        } else {
            0.
        };
        row[43] = brake * brake_force * 1000. * dt / wheels;
        row[64] = grip * friction;
        row[66..69].fill(0.);
        row[71] = compression;
    }
    for _ in 0..16 {
        for row in rows.chunks_exact_mut(ROW) {
            let (axes, loads) = row.split_at_mut(66);
            let (a, b) = endpoints(axes, bodies);
            let (u, v) = (&axes[22..], &axes[44..]);
            // Include the velocity change due to this spring in the damper term.
            let gain = axes[20];
            let old = loads[0];
            let next = (old
                + (axes[21] - gain * speed(None, axes, a, b) - old) / (1. + gain / axes[19]))
                .max(0.);
            let change = next - old;
            if change != 0. {
                apply(None, a, axes, 0, change);
                apply(None, b, axes, 1, -change);
            }
            loads[0] = next;
            // Braking takes priority over drive. Both tangents use the same
            // pre-friction velocities and share a single Coulomb disk.
            let brake = u[21];
            let x = if brake > 0. {
                (loads[1] - speed(None, u, a, b) * u[19]).clamp(-brake, brake)
            } else {
                u[20]
            };
            let y = loads[2] - speed(None, v, a, b) * v[19];
            let limit = v[20] * next;
            let length = hypot(x, y);
            let scale = if length > limit { limit / length } else { 1. };
            let (x, y) = (x * scale, y * scale);
            let (dx, dy) = (x - loads[1], y - loads[2]);
            if dx != 0. || dy != 0. {
                apply(None, a, u, 0, dx);
                apply(None, a, v, 0, dy);
                if axes[3] != 0. {
                    apply(None, b, u, 1, -dx);
                    apply(None, b, v, 1, -dy);
                }
            }
            loads[1] = x;
            loads[2] = y;
        }
    }
    // Later wheels can change an earlier wheel's final surface speed.
    for row in rows.chunks_exact_mut(ROW) {
        let (a, b) = endpoints(row, bodies);
        let (dt, compression, radius) = (row[70], row[71], row[72]);
        row[69] -= speed(None, &row[22..], a, b) * dt / radius;
        // Spread each impulse over the substep, preserving static ride height.
        for k in 0..3 {
            row[71 + k] =
                (row[4 + k] * row[66] + row[26 + k] * row[67] + row[48 + k] * row[68]) * (1. / dt);
        }
        for load in &mut row[66..69] {
            *load /= 1000. * dt;
        }
        row[70] = compression;
        if !row[66..].iter().all(|x| x.is_finite()) {
            return -1;
        }
    }
    n as i32
}
