//! Implicit ray suspension and grip-limited tire impulses. All wheels share
//! endpoint velocities, including wheels on other cars resting on the same body.
use super::{apply, endpoints, speed};
use crate::{hypot, LIMIT};

// Each wheel has three standard 22-word impulse axes. Slots 19..22 store
// normal mass/gain/bias, rolling mass/drive/brake, lateral mass/grip/reserved.
// Output is the three accumulated loads and final longitudinal speed.
const ROW: usize = 70;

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
        if !row[..65].iter().all(|v| v.is_finite())
            || row[0] == row[1]
            || row[..2]
                .iter()
                .any(|&id| id < 1. || id > m as f64 || id.fract() != 0.)
            || row[19] <= 0.
            || row[20] < 0.
            || row[41] <= 0.
            || row[43] < 0.
            || row[63] <= 0.
            || row[64] < 0.
        {
            return -1;
        }
        row[66..].fill(0.);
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
        row[69] = speed(None, &row[22..], a, b);
        if !row[66..].iter().all(|x| x.is_finite()) {
            return -1;
        }
    }
    n as i32
}
