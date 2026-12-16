//! One complete rigid interval across the host boundary. All state travels
//! in the packet so worlds can interleave and switch to an observed step.
//! Header: n, dt, entry, gravity xyz, 15 counters and resting count.
//! Rows: shape, half xyz, mass (0 fixed), CCD, friction, bounce, layers,
//! position xyz, orientation xyzw, velocity xyz and spin xyz.
//! Tail: contact keys then resting (key, friction) pairs.
use super::{Body, Load, Shape, World};
use crate::{geometry::vec3, packet_index};
const HEADER: usize = 22;
const ROW: usize = 22;
// v2 appends a load-present flag to the header, then a rotation code
// (0 free, 1..3 x/y/z, 4 locked), force xyz and moment xyz to each row.
// v3 adds a count of resting pairs in the input tail and per-body push flags.
// v4 keeps the v3 layout. The final row word stores pushed (bit 0)
// and disabled (bit 1), even when there are no resting pairs.
fn step(packet: &mut [f64], version: usize) -> Option<usize> {
    let extended = version >= 2;
    let (h, data) = packet.split_at_mut_checked(HEADER + version.min(3) - 1)?;
    let width = match version {
        1 => ROW,
        2 => ROW + 7,
        _ => ROW + 8,
    };
    let n = packet_index(h[0], 256)?;
    if n == 0 || data.len() != width * n + 3 * n * (n - 1) / 2 {
        return None;
    }
    let (rows, tail) = data.split_at_mut(width * n);
    let mut input = Vec::with_capacity(n);
    for r in rows.chunks_exact(width) {
        input.push(Body {
            shape: match r[0] {
                0. => Shape::Box,
                1. => Shape::Sphere,
                2. => Shape::Cylinder,
                _ => return None,
            },
            half: vec3(&r[1..]),
            mass: (r[4] != 0.).then_some(r[4]),
            ccd: packet_index(r[5], 1)? != 0,
            friction: r[6],
            restitution: r[7],
            position: vec3(&r[9..]),
            orientation: r[12..16].try_into().ok()?,
            velocity: vec3(&r[16..]),
            spin: vec3(&r[19..]),
        });
    }
    let mut world = World::with_timing(input, vec3(&h[3..]), packet_index(h[2], 1)? != 0).ok()?;
    for (b, r) in world.bodies.iter_mut().zip(rows.chunks_exact(width)) {
        b.groups = packet_index(r[8], u32::MAX as usize)? as u32;
    }
    if extended {
        let active = packet_index(h[HEADER], 1)? == 1;
        let mut loads = Vec::new();
        for (i, row) in rows.chunks_exact(width).enumerate() {
            let axis = packet_index(row[ROW], 4)?;
            if axis != 0 {
                world.restrict_rotation(i, axis - 1).ok()?
            }
            if active {
                loads.push(Load {
                    force: vec3(&row[ROW + 1..]),
                    moment: vec3(&row[ROW + 4..]),
                })
            }
        }
        if active {
            world.set_loads(&loads).ok()?
        }
    }
    if version >= 3 {
        let count = packet_index(h[HEADER + 1], n * (n - 1) / 2)?;
        if version == 4 || count > 0 {
            for (b, row) in world.bodies.iter_mut().zip(rows.chunks_exact(width)) {
                let flags = packet_index(row[ROW + 7], if version == 4 { 3 } else { 1 })?;
                b.enabled = flags & 2 == 0;
                b.pushed = b.enabled && flags & 1 != 0;
            }
        }
        if count > 0 {
            let mut unique = std::collections::BTreeSet::new();
            for pair in tail.chunks_exact(2).take(count) {
                let key = packet_index(pair[0], n * n - 1)?;
                let (i, j) = (key / n, key % n);
                if i < world.fixed
                    || i >= j
                    || !unique.insert(key)
                    || !pair[1].is_finite()
                    || pair[1] < 0.
                    || world.bodies[i].body.restitution != 0.
                    || world.bodies[j].body.restitution != 0.
                {
                    return None;
                }
                world.resting.push((key, pair[1]));
            }
        }
    }
    world.step(h[1]).ok()?;
    let stats = &world.stats;
    h[6..HEADER].copy_from_slice(
        &[
            stats.substeps,
            stats.sphere_splits,
            stats.box_splits,
            stats.cylinder_splits,
            stats.direct,
            stats.sweeps,
            stats.checks,
            stats.narrow,
            stats.passes,
            stats.limit_hits,
            stats.normal_blocks,
            stats.friction_blocks,
            stats.budget_hits,
            stats.normal_peak,
            stats.friction_peak,
            world.resting.len(),
        ]
        .map(|v| v as f64),
    );
    for (b, r) in world.bodies().zip(rows.chunks_exact_mut(width)) {
        r[9..12].copy_from_slice(&b.position);
        r[12..16].copy_from_slice(&b.orientation);
        r[16..19].copy_from_slice(&b.velocity);
        r[19..22].copy_from_slice(&b.spin);
    }
    let mut count = 0;
    for (i, j) in world.contacts() {
        tail[count] = (i * n + j) as f64;
        count += 1;
    }
    for ((key, mu), out) in world
        .resting
        .into_iter()
        .zip(tail[count..].chunks_exact_mut(2))
    {
        out.copy_from_slice(&[key as f64, mu]);
    }
    Some(count)
}
pub(crate) fn run(packet: &mut [f64]) -> i32 {
    step(packet, 1).map_or(-1, |n| n as i32)
}

pub(crate) fn run_v2(packet: &mut [f64]) -> i32 {
    step(packet, 2).map_or(-1, |n| n as i32)
}

pub(crate) fn run_v3(packet: &mut [f64]) -> i32 {
    step(packet, 3).map_or(-1, |n| n as i32)
}

pub(crate) fn run_v4(packet: &mut [f64]) -> i32 {
    step(packet, 4).map_or(-1, |n| n as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disabled_interval_preserves_velocity_and_does_not_consume_ccd_budget() {
        let start = HEADER + 2;
        let mut p = vec![0.; start + ROW + 8];
        p[..2].copy_from_slice(&[1., 0.01]);
        let b = &mut p[start..];
        b[..6].copy_from_slice(&[1., 1., 1., 1., 1., 1.]);
        b[15] = 1.;
        b[16] = 1e6;
        b[29] = 2.;
        assert_eq!(run_v4(&mut p), 0);
        assert_eq!(p[start + 9], 0.);
        assert_eq!(p[start + 16], 1e6);
        p[start + 29] = 4.;
        assert_eq!(run_v4(&mut p), -1);
        p[start + 29] = 0.;
        p[start + 16] = 100.;
        assert_eq!(run_v4(&mut p), 0);
        assert!((p[start + 9] - 1.).abs() < 1e-12);
    }

    #[test]
    fn layer_changes_and_invalid_rows_between_intervals() {
        let mut packet = vec![0.; HEADER + 2 * ROW + 3];
        packet[..2].copy_from_slice(&[2., 0.01]);
        for row in packet[HEADER..].chunks_exact_mut(ROW) {
            row[..4].copy_from_slice(&[1., 1., 1., 1.]);
            row[15] = 1.;
        }
        let ball = HEADER + ROW;
        packet[ball + 4] = 1.;
        packet[ball + 9] = 1.5;
        packet[ball + 8] = 65537.;
        assert_eq!(run(&mut packet), 0);
        assert_eq!(packet[ball + 9], 1.5);
        packet[HEADER + 8] = 65537.;
        assert_eq!(run(&mut packet), 1);
        assert_eq!(packet[HEADER + 2 * ROW], 2.);
        assert!((packet[ball + 9] - 2.).abs() < 1e-6);
        packet[ball + 8] = -1.;
        let before = packet.clone();
        assert_eq!(run(&mut packet), -1);
        assert_eq!(packet, before);
        assert_eq!(run(&mut packet[..HEADER]), -1);
    }
}
