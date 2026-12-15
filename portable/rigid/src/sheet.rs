//! Simultaneous vertex-face and edge-edge corrections. A page never moves
//! particles until all contacts in the pair have contributed to the same solve.
use crate::{
    contacts::mix_friction,
    dot,
    geometry::{add, norm2, scale, vec3},
};

// Header: capacity, active particles, contacts, gap, two friction coefficients,
// shared relaxation, final page, work, overlap, two scale bounds, ordered count.
const HEADER: usize = 13;
const PARTICLE: usize = 12; // previous xyz, inverse mass, sum xyz, prior xyz, weight, order
const CONTACT: usize = 15; // four IDs, four coefficients, delta, first face normal, side

fn index(x: f64, limit: usize) -> Option<usize> {
    (x >= 0. && x < limit as f64 && x.fract() == 0.).then_some(x as usize)
}

fn solve(packet: &mut [f64]) -> Option<i32> {
    let (h, body) = packet.split_first_chunk_mut::<HEADER>()?;
    if !h.iter().all(|x| x.is_finite()) || h[3] <= 0. || h[4] < 0. || h[5] < 0. {
        return None;
    }
    let capacity = index(h[0], 8193)?;
    let active = index(h[1], capacity + 1)?;
    let (particles, rows) = body.split_at_mut_checked(capacity * PARTICLE)?;
    let count = index(h[2], rows.len() / CONTACT + 1)?;
    let gap = h[3];
    let mu = mix_friction(h[4], h[5]);
    let mut used = index(h[12], active + 1)?;
    for row in rows.chunks_exact(CONTACT).take(count) {
        if !row.iter().all(|x| x.is_finite()) {
            return None;
        }
        let side = index(row[14], 2)?;
        let mut ids = [0; 4];
        let mut old = [0.; 3];
        let mut mass = 0.;
        for (k, id) in ids.iter_mut().enumerate() {
            *id = index(row[k], active)? * PARTICLE;
            let p = &particles[*id..];
            if !p[..4].iter().all(|x| x.is_finite()) || p[3] < 0. {
                return None;
            }
            old = add(old, vec3(p), row[4 + k]);
            mass += p[3] * row[4 + k].powi(2);
        }
        if mass == 0. {
            continue;
        }
        let delta = vec3(&row[8..]);
        let mut distance = norm2(delta).sqrt();
        let old_sq = norm2(old);
        let normal = if distance < 1e-10 {
            if old_sq < 1e-20 {
                scale(vec3(&row[11..]), if side == 0 { -1. } else { 1. })
            } else {
                scale(old, 1. / old_sq.sqrt())
            }
        } else {
            if dot(&delta, &old) < 0. {
                distance = -distance
            }
            scale(delta, 1. / distance)
        };
        let depth = gap - distance;
        if depth <= 0. {
            continue;
        }
        let nn = norm2(normal);
        let tangent = if nn == 0. {
            old
        } else {
            add(old, normal, -dot(&normal, &old) / nn)
        };
        let len = norm2(tangent).sqrt();
        let slip = if len > 0. {
            scale(scale(tangent, 1. / len), len.min(mu * depth))
        } else {
            [0.; 3]
        };
        // Move previous positions along with initial overlap to avoid launch energy.
        let prior = scale(normal, depth.min((gap - old_sq.sqrt()).max(0.)));
        h[9] = h[9].max(norm2(prior).sqrt() / gap);
        let change = add(slip, normal, depth);
        h[8] += norm2(change) / mass;
        for (k, id) in ids.into_iter().enumerate() {
            let factor = row[4 + k] * particles[id + 3] / mass;
            if factor == 0. {
                continue;
            }
            if particles[id + 10] == 0. {
                // Preserve first-contribution order for the residual reduction.
                if used >= active {
                    return None;
                }
                particles[used * PARTICLE + 11] = (id / PARTICLE) as f64;
                used += 1;
            }
            let p = &mut particles[id..];
            for j in 0..3 {
                p[4 + j] += change[j] * factor;
                p[7 + j] += prior[j] * factor;
            }
            p[10] += factor.abs();
            let split = if row[4] == 1. { 1 } else { 2 };
            let owner = if k < split { side } else { 1 - side };
            h[10 + owner] = h[10 + owner].max(p[10]);
        }
    }
    h[12] = used as f64;
    if h[7] == 0. {
        return Some(0);
    }
    let mut norm = 0.;
    for i in 0..used {
        let at = index(particles[i * PARTICLE + 11], active)? * PARTICLE;
        let p = &particles[at..];
        norm += norm2(vec3(&p[4..])) / p[3];
    }
    if !norm.is_finite() || !h[8].is_finite() {
        return None;
    }
    // Both mobile sheets must use the same scale to preserve momentum.
    let step = if norm == 0. {
        0.
    } else {
        1_f64
            .min(h[8] / norm)
            .min((1.8 - 0.8 * h[9]) / (h[10] + h[11]))
    };
    for p in particles.chunks_exact_mut(PARTICLE).take(active) {
        if p[10] > 0. {
            p[10] = if h[6] != 0. { step } else { 1. / p[10].max(1.) }
        }
    }
    Some(used as i32)
}
pub fn run(packet: &mut [f64]) -> i32 {
    solve(packet).unwrap_or(-1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Vec<f64> {
        let mut p = vec![0.; HEADER + 4 * PARTICLE + CONTACT];
        p[..8].copy_from_slice(&[4., 4., 1., 1., 0.25, 0.75, 0., 1.]);
        p[HEADER..HEADER + 4].copy_from_slice(&[1., 0., 0.75, 1.]);
        p[HEADER + 4 * PARTICLE..].copy_from_slice(&[
            0., 1., 2., 3., 1., -0.5, -0.25, -0.25, 0., 0., 0.5, 0., 0., 1., 0.,
        ]);
        p
    }

    #[test]
    fn pinned_face_limits_slip_and_excludes_prior_separation() {
        let mut p = sample();
        assert_eq!(run(&mut p), 1);
        // Tangential correction cannot exceed mean friction times depth.
        assert_eq!(
            &p[HEADER + 4..HEADER + 11],
            &[0.25, 0., 0.5, 0., 0., 0., 1.]
        );
        p = sample();
        p[HEADER] = 0.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[HEADER + 9], 0.25);
    }

    #[test]
    fn reject_incomplete_pages_invalid_indices_and_nonfinite_particles() {
        let mut p = sample();
        for len in 0..p.len() {
            assert_eq!(run(&mut p[..len]), -1);
        }
        for (i, v) in [
            (HEADER + 4 * PARTICLE, 4.),
            (HEADER + 1, f64::NAN),
            (HEADER + 3, -1.),
            (3, 0.),
            (5, -1.),
            (1, 5.),
        ] {
            let mut p = sample();
            p[i] = v;
            assert_eq!(run(&mut p), -1);
        }
    }
}
