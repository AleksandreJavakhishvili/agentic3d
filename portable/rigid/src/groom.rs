//! Closed tapered strand bundles. Control paths are in local millimetres.
//! Packet: 10 settings, XYZ control points, XYZ positions, triangle indices.
use crate::geometry::{add, cross, length, normalized, scale, sub, vec3, V};
use std::f64::consts::TAU;

fn frame(axis: V, last: Option<V>) -> (V, V) {
    let mut side = last.map(|v| cross(axis, cross(v, axis))).unwrap_or([0.; 3]);
    if length(side) < 1e-8 {
        side = cross(
            axis,
            if axis[2].abs() < 0.9 {
                [0., 0., 1.]
            } else {
                [1., 0., 0.]
            },
        );
    }
    let u = normalized(side);
    (u, cross(axis, u))
}

// Hermite tangents follow the bisector, bounded by the shorter incident edge.
fn path(points: &[V], steps: usize) -> Option<Vec<(V, V, V)>> {
    let mut slopes = Vec::new();
    for (i, &p) in points.iter().enumerate() {
        let before = sub(p, points[i.saturating_sub(1)]);
        let after = sub(points[(i + 1).min(points.len() - 1)], p);
        if i > 0 && length(before) < 1e-7 {
            return None;
        }
        let t = if i == 0 {
            after
        } else if i + 1 == points.len() {
            before
        } else {
            scale(
                normalized(add(normalized(before), normalized(after), 1.)),
                length(before).min(length(after)),
            )
        };
        if length(t) < 1e-8 {
            return None;
        }
        slopes.push(t);
    }
    let mut samples = Vec::new();
    let mut last = None;
    for (i, ab) in points.windows(2).enumerate() {
        let delta = sub(ab[1], ab[0]);
        for j in 0..steps {
            let t = j as f64 / steps as f64;
            let a = slopes[i];
            let b = slopes[i + 1];
            let center = add(
                add(
                    add(ab[0], delta, t * t * (3. - 2. * t)),
                    a,
                    t * (1. - t) * (1. - t),
                ),
                b,
                t * t * (t - 1.),
            );
            let tangent = add(
                add(scale(delta, 6. * t * (1. - t)), a, 1. - 4. * t + 3. * t * t),
                b,
                3. * t * t - 2. * t,
            );
            if length(tangent) < 1e-9 {
                return None;
            }
            let (u, v) = frame(normalized(tangent), last);
            samples.push((center, u, v));
            last = Some(u);
        }
    }
    let (u, v) = frame(normalized(*slopes.last()?), last);
    samples.push((*points.last()?, u, v));
    Some(samples)
}

pub fn run(packet: &mut [f64]) -> i32 {
    let Some((h, body)) = packet.split_first_chunk_mut::<10>() else {
        return -1;
    };
    let [groups, controls, steps, count, radius, width, clump, wave, turns, seed] = *h;
    if !h.iter().all(|v| v.is_finite())
        || [groups, controls, steps, count, seed]
            .iter()
            .any(|x| x.fract() != 0.)
        || !(1.0..=256.).contains(&groups)
        || !(2.0..=64.).contains(&controls)
        || !(1.0..=32.).contains(&steps)
        || !(1.0..=25000.).contains(&count)
        || !(0.0001..=100.).contains(&radius)
        || !(0.0..=1000.).contains(&width)
        || !(0.0..=1.).contains(&clump)
        || !(0.0..=1000.).contains(&wave)
        || !(0.0..=64.).contains(&turns)
        || !(0.0..=4294967295.).contains(&seed)
    {
        return -1;
    }
    let (groups, controls, steps, count) = (
        groups as usize,
        controls as usize,
        steps as usize,
        count as usize,
    );
    let rings = (controls - 1) * steps;
    let hairs = groups * count;
    if hairs > 100000 / (3 * rings + 1) || wave > 0. && turns * 4. > rings as f64 {
        return -1;
    }
    let vertices = hairs * (3 * rings + 1);
    let input = 3 * groups * controls;
    if body.len() != input + 3 * vertices + 3 * hairs * (6 * rings - 2) {
        return -1;
    }
    let (guides, output) = body.split_at_mut(input);
    if guides.iter().any(|x| !x.is_finite() || x.abs() > 10000.) {
        return -1;
    }
    let (positions, indices) = output.split_at_mut(3 * vertices);
    let mut next = 0;
    let mut index = 0;
    let mut tri = |a: usize, b: usize, c: usize| {
        indices[index..index + 3].copy_from_slice(&[a as f64, b as f64, c as f64]);
        index += 3;
    };
    for (i, guide) in guides.chunks_exact(3 * controls).enumerate() {
        // Density changes keep every existing strand on each guide stable.
        let mut state = (seed as u32).wrapping_add((i as u32).wrapping_mul(0x9e3779b9));
        let mut random = || {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            state as f64 / 4294967296.
        };
        let points: Vec<_> = guide.chunks_exact(3).map(vec3).collect();
        let Some(samples) = path(&points, steps) else {
            return -2;
        };
        for _ in 0..count {
            let phase = random() * TAU;
            let offset = width * random().sqrt();
            let spin = random() * TAU;
            let twist = random() * TAU;
            let thickness = radius * (0.75 + 0.25 * random());
            let mut centers = Vec::with_capacity(samples.len());
            for (i, &(center, u, v)) in samples.iter().enumerate() {
                let t = i as f64 / rings as f64;
                let r = offset * (1. - clump * t);
                let angle = spin + TAU * turns * t;
                let x = r * phase.cos() + wave * (angle.cos() - spin.cos());
                let y = r * phase.sin() + wave * (angle.sin() - spin.sin());
                centers.push(add(add(center, u, x), v, y));
            }
            let mut last = None;
            for i in 0..rings {
                let tangent = sub(centers[i + 1], centers[i.saturating_sub(1)]);
                if length(tangent) < 1e-9 {
                    return -2;
                }
                let (u, v) = frame(normalized(tangent), last);
                last = Some(u);
                let base = next;
                let r = thickness * (1. - 0.85 * i as f64 / rings as f64);
                for j in 0..3 {
                    let angle = twist + TAU * j as f64 / 3.;
                    let p = add(add(centers[i], u, r * angle.cos()), v, r * angle.sin());
                    positions[next * 3..next * 3 + 3].copy_from_slice(&p);
                    next += 1;
                }
                if i == 0 {
                    tri(base, base + 2, base + 1)
                }
                for j in 0..3 {
                    let a = base + j;
                    let b = base + (j + 1) % 3;
                    if i + 1 == rings {
                        tri(a, b, next)
                    } else {
                        tri(a, b, b + 3);
                        tri(a, b + 3, a + 3);
                    }
                }
            }
            positions[next * 3..next * 3 + 3].copy_from_slice(&centers[rings]);
            next += 1;
        }
    }
    next as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_invalid_sizes_before_indexing() {
        let mut p = [1.; 16];
        p[1] = 2.;
        p[7] = 0.;
        assert_eq!(run(&mut p), -1);
        p[0] = f64::INFINITY;
        assert_eq!(run(&mut p), -1);
        p[0] = 256.;
        p[3] = 25000.;
        assert_eq!(run(&mut p), -1);
    }
    #[test]
    fn straight_bundle_starts_on_root_disk_and_converges_at_tip() {
        let mut p = [0.; 16 + 4 * 3 + 4 * 3];
        p[..16].copy_from_slice(&[
            1., 2., 1., 1., 0.025, 0.2, 1., 0., 0., 1., 0., 0., 1., 0., 0., 4.,
        ]);
        assert_eq!(run(&mut p), 4);
        assert_eq!(&p[25..28], &[0., 0., 4.]);
        // Clumping tilts the cross-section. Its center stays in the root plane.
        let mut center = [0.; 3];
        for root in p[16..25].chunks_exact(3) {
            center = add(center, vec3(root), 1. / 3.);
            assert!(root[0].hypot(root[1]) <= 0.225);
        }
        assert!((center[2] - 1.).abs() < 1e-12);
        assert!(center[0].hypot(center[1]) <= 0.2);
        p[15] = 1.;
        assert_eq!(run(&mut p), -2);
    }
}
