//! Resolve independent contacts in one call. Only islands that exceeded the
//! scalar sweep budget pay for grouping, local indexing and factorization.
use super::{coupled, refinement, speed, sweeps};
use crate::{islands, packet_index as index, LIMIT};

#[derive(Default)]
struct Stats {
    passes: usize,
    exhausted: bool,
    normals: usize,
    friction: usize,
    normal_peak: f64,
    friction_peak: f64,
    rejected: f64,
}

fn friction(
    axes: &[f64],
    loads: &mut [f64],
    bodies: &mut [f64],
    stats: &mut Stats,
) -> Option<bool> {
    let n = axes.len() / 66;
    let mut system = vec![0.; coupled::HEADER];
    system[..5].copy_from_slice(&[0., n as f64, (bodies.len() / 6) as f64, 1., 1.]);
    for (axis, load) in axes.chunks_exact(66).zip(loads.chunks_exact(4)) {
        coupled::append_contact(&mut system, axis, [axis[0], axis[1]], load);
    }
    let at = system.len();
    system.extend_from_slice(bodies);
    let code = coupled::run_v2(&mut system);
    stats.normal_peak = stats.normal_peak.max(system[6]);
    stats.friction_peak = stats.friction_peak.max(system[7]);
    stats.rejected += system[8];
    if code < 0 {
        return None;
    }
    if code == 0 {
        return Some(false);
    }
    bodies.copy_from_slice(&system[at..]);
    for (load, rows) in loads
        .chunks_exact_mut(4)
        .zip(system[coupled::HEADER..at].chunks_exact(3 * coupled::ROW))
    {
        for (slot, row) in load.iter_mut().zip(rows.chunks_exact(coupled::ROW)) {
            *slot = row[22];
        }
    }
    Some(true)
}

fn settled(axes: &[f64], loads: &[f64], bodies: &[f64]) -> bool {
    axes.chunks_exact(66)
        .zip(loads.chunks_exact(4))
        .all(|(r, l)| {
            let a = &bodies[6 * (r[0] as usize - 1)..];
            let b = &bodies[6 * (r[1] as usize - 1)..];
            let trial = l[0] + (r[21] - speed(None, r, a, b)) * r[19];
            (trial.max(0.) - l[0]).abs() < 1e-11
        })
}

fn recover(
    axes: &[f64],
    loads: &mut [f64],
    bodies: &mut [f64],
    extra: usize,
    stats: &mut Stats,
) -> Option<()> {
    let rough = axes.chunks_exact(66).any(|r| r[20] > 0.);
    let normal = refinement::independent(axes, loads, bodies);
    if let Some(peak) = normal {
        stats.normal_peak = stats.normal_peak.max(peak as f64);
        stats.normals += 1;
        if !rough && settled(axes, loads, bodies) {
            return Some(());
        }
    }
    // Changed normal loads require a new disk projection even on large
    // islands with zero spare passes. Only smooth contacts may over-relax.
    let (limit, omega) = if !rough {
        (extra, 1.7)
    } else if normal.is_some() {
        (extra.max(1), 1.)
    } else if friction(axes, loads, bodies, stats)? {
        stats.friction += 1;
        (4, 1.)
    } else {
        stats.exhausted = true;
        return Some(());
    };
    let code = sweeps(axes, loads, bodies, 0, limit, omega);
    if code < 0 {
        return None;
    }
    stats.passes += if code == 0 { limit } else { code as usize };
    stats.exhausted |= code == 0;
    Some(())
}

fn refine(axes: &[f64], loads: &mut [f64], bodies: &mut [f64], stats: &mut Stats) -> Option<()> {
    let n = axes.len() / 66;
    let extra = (12288 / n).min(512);
    // Release the island workspace before the bordered solver orders its
    // matrix using the same workspace. Static endpoints never link stacks.
    let mut order = Vec::new();
    let mut ends = Vec::new();
    islands::visit(
        n,
        |i| {
            let row = &axes[66 * i..];
            [0, 1].map(|k| if row[k + 2] == 0. { 0 } else { row[k] as usize })
        },
        |group| {
            if group.iter().any(|&i| loads[4 * i + 3] >= 1e-11) {
                order.extend_from_slice(group);
                ends.push(order.len());
            }
        },
    )?;
    let mut ids = vec![0; bodies.len() / 6];
    let (mut members, mut rows, mut impulses, mut velocities) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut first = 0;
    for end in ends {
        let group = &order[first..end];
        first = end;
        members.clear();
        rows.clear();
        impulses.clear();
        velocities.clear();
        for &i in group {
            let at = rows.len();
            rows.extend_from_slice(&axes[i * 66..i * 66 + 66]);
            impulses.extend_from_slice(&loads[4 * i..4 * i + 4]);
            for k in 0..2 {
                let id = rows[at + k] as usize - 1;
                if ids[id] == 0 {
                    members.push(id);
                    ids[id] = members.len();
                    velocities.extend_from_slice(&bodies[6 * id..6 * id + 6]);
                }
                for side in [0, 22, 44] {
                    rows[at + side + k] = ids[id] as f64;
                }
            }
        }
        recover(&rows, &mut impulses, &mut velocities, extra, stats)?;
        for (id, v) in members.iter().copied().zip(velocities.chunks_exact(6)) {
            ids[id] = 0;
            bodies[6 * id..6 * id + 6].copy_from_slice(v);
        }
        for (&i, l) in group.iter().zip(impulses.chunks_exact(4)) {
            loads[4 * i..4 * i + 4].copy_from_slice(l);
        }
    }
    Some(())
}

// v1 geometry and state, with supported body count, pair preload and
// angular contact flags replacing the three scalar solver settings.
fn solve(packet: &mut [f64]) -> Option<()> {
    let (p, out) = packet.split_at_mut_checked(packet.len().checked_sub(7)?)?;
    let ([supported, pair, angular], b) = super::parse(p)?;
    let supported = index(supported, 2 * LIMIT)?;
    let pair = index(pair, 1)?;
    let limit = if index(angular, 1)? == 1 { 256 } else { 32 };
    // Six supports already saturate the normal preload budget.
    let warm = (18 * supported.min(6).pow(2).max(pair)).min(480);
    let code = sweeps(b.axes, b.loads, b.bodies, warm, limit, 1.);
    if code < 0 {
        return None;
    }
    let mut stats = Stats {
        passes: if code == 0 { limit } else { code as usize },
        ..Stats::default()
    };
    if code == 0 {
        refine(b.axes, b.loads, b.bodies, &mut stats)?;
        if !b.loads.iter().chain(b.bodies.iter()).all(|x| x.is_finite()) {
            return None;
        }
    }
    out.copy_from_slice(&[
        stats.passes as f64,
        stats.exhausted as u8 as f64,
        stats.normals as f64,
        stats.friction as f64,
        stats.normal_peak,
        stats.friction_peak,
        stats.rejected,
    ]);
    Some(())
}

pub fn run(p: &mut [f64]) -> i32 {
    solve(p).map_or(-1, |_| 0)
}
