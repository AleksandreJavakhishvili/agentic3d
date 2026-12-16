//! Local mm root, joint, tip, target, pole, blend, dimensions, then normalized xyz triples.
use crate::geometry::{add, cross, length, multiply, normalized, rotate, sub, vec3, Q, V};

fn unit(q: Q) -> Q {
    let d = q.iter().map(|x| x * x).sum::<f64>().sqrt();
    q.map(|x| x / d)
}
fn arc(a: V, b: V) -> Q {
    let [x, y, z] = cross(a, b);
    let w = 1. + crate::dot(&a, &b);
    if w < 1e-14 {
        let [x, y, z] = normalized(cross(
            a,
            if a[0].abs() < 0.9 {
                [1., 0., 0.]
            } else {
                [0., 1., 0.]
            },
        ));
        return [x, y, z, 0.];
    }
    unit([x, y, z, w])
}

/// Mode (0 deform, 1 audit), column-major part matrix, then a skin_v1 packet.
/// A mesh matrix scales each orthogonal axis by its own dimension. Remove
/// that scale when projecting the world target into local millimetres.
/// The bend pole stays attached to the part.
pub fn world(packet: &mut [f64]) -> i32 {
    if packet.len() < 39
        || !matches!(packet[0], 0. | 1.)
        || !packet[1..17].iter().all(|x| x.is_finite())
    {
        return -1;
    }
    let (header, p) = packet.split_at_mut(17);
    let m = &header[1..];
    let offset = sub(vec3(&p[9..]), vec3(&m[12..]));
    let mut axes = [[0.; 3]; 3];
    for i in 0..3 {
        let axis = vec3(&m[4 * i..]);
        let scale = length(axis);
        if scale == 0. || !scale.is_finite() {
            return -1;
        }
        axes[i] = axis.map(|v| v / scale);
        if axes[..i]
            .iter()
            .any(|a| crate::dot(a, &axes[i]).abs() > 1e-6)
        {
            return -1;
        }
    }
    let target = vec3(&p[9..]);
    p[9..12].copy_from_slice(&axes.map(|axis| crate::dot(&axis, &offset)));
    let status = if header[0] == 1. { audit(p) } else { run(p) };
    p[9..12].copy_from_slice(&target);
    status
}

pub fn run(p: &mut [f64]) -> i32 {
    solve::<false>(p)
}

/// Same input as skin_v1. Return minimum determinant, its zero-based vertex,
/// nonpositive count, and maximum determinant in the first four slots.
/// The bind vertices remain untouched across samples.
pub fn audit(p: &mut [f64]) -> i32 {
    solve::<true>(p)
}

fn solve<const AUDIT: bool>(p: &mut [f64]) -> i32 {
    if p.len() < 22 || (p.len() - 19) % 3 != 0 || !p.iter().all(|v| v.is_finite()) {
        return -1;
    }
    let root = vec3(p);
    let joint = vec3(&p[3..]);
    let tip = vec3(&p[6..]);
    let target = vec3(&p[9..]);
    let dims = vec3(&p[16..]);
    if dims.iter().any(|&v| v <= 0.) || p[15] <= 0. {
        return -1;
    }
    let a = sub(joint, root);
    let b = sub(tip, joint);
    let mut ik = [0.; 14];
    ik[..3].copy_from_slice(&root);
    ik[3..9].copy_from_slice(&p[9..15]);
    ik[9] = length(a);
    ik[10] = length(b);
    let status = crate::ik::run(&mut ik);
    if status != 0 {
        return status;
    }
    let posed = vec3(&ik[11..]);
    let (u, v) = (normalized(a), normalized(b));
    let axis = normalized(add(u, v, 1.));
    // Keep both endpoints outside the blend, even on a tightly bent bind pose.
    let width = p[15].min(crate::dot(&a, &axis)).min(crate::dot(&b, &axis));
    if width <= 0. {
        return -1;
    }
    if target == tip && length(sub(posed, joint)) <= (ik[9] + ik[10]) * 1e-12 {
        if AUDIT {
            p[..4].copy_from_slice(&[1., 0., 0., 1.]);
        }
        return 0;
    }
    let q = arc(u, normalized(sub(posed, root)));
    let mut r = arc(v, normalized(sub(target, posed)));
    if (0..4).map(|i| q[i] * r[i]).sum::<f64>() < 0. {
        r = r.map(|x| -x);
    }
    let delta: Q = std::array::from_fn(|i| r[i] - q[i]);
    let mut stats = [f64::INFINITY, 0., 0., f64::NEG_INFINITY];
    for (index, xyz) in p[19..].chunks_exact_mut(3).enumerate() {
        let offset = std::array::from_fn(|i| xyz[i] * dims[i] - joint[i]);
        let t = (0.5 + 0.5 * crate::dot(&offset, &axis) / width).clamp(0., 1.);
        let weight = t * t * (3. - 2. * t);
        // Both rotations pivot about the shared joint. Blend on the unit
        // sphere to avoid shrinking the cross section at the hinge.
        let raw: Q = std::array::from_fn(|i| q[i] + weight * delta[i]);
        if AUDIT {
            // F(x) = R(s)x + joint, s = axis dot x. The matrix determinant
            // lemma gives det J = 1 + axis dot (omega cross x), where omega
            // is the local angular velocity per mm of signed distance.
            // Normalizing raw contributes only a real term to conj(Q) Q'.
            let [x, y, z, w] = raw;
            let angular = multiply([-x, -y, -z, w], delta);
            let factor = 6. * t * (1. - t) / (width * raw.iter().map(|x| x * x).sum::<f64>());
            let det = 1. + factor * crate::dot(&axis, &cross(vec3(&angular), offset));
            if !det.is_finite() {
                return -1;
            }
            if det < stats[0] {
                stats[0] = det;
                stats[1] = index as f64;
            }
            if det <= 0. {
                stats[2] += 1.;
            }
            stats[3] = stats[3].max(det);
            continue;
        }
        let blend = unit(raw);
        let point = add(posed, rotate(blend, offset), 1.);
        for i in 0..3 {
            xyz[i] = point[i] / dims[i];
            if !xyz[i].is_finite() {
                return -1;
            }
        }
    }
    if AUDIT {
        p[..4].copy_from_slice(&stats);
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn analytic_determinants_match_centered_differences_in_world_units() {
        let mut p = [
            -2., 0., 0., 0., 0., 0., 2., 0., 0., 0., 2., 0., 0., 0., 0., 0.6, 4., 2., 1., 0., 0.,
            0.,
        ];
        for target in [[0., 2., 0.], [-0.5, 1.5, 0.7], [1., 1., -1.]] {
            p[9..12].copy_from_slice(&target);
            for i in -9..=9 {
                p[19] = i as f64 * 0.02;
                p[20] = 0.5;
                let mut measurement = p;
                assert_eq!(audit(&mut measurement), 0);
                assert_eq!(&measurement[19..], &p[19..]);
                let derivative = |axis: usize| {
                    let sample = |h: f64| {
                        let mut v = p;
                        v[19 + axis] += h / v[16 + axis];
                        assert_eq!(run(&mut v), 0);
                        std::array::from_fn(|j| v[19 + j] * p[16 + j])
                    };
                    crate::geometry::scale(sub(sample(1e-6), sample(-1e-6)), 0.5e6)
                };
                let actual = crate::dot(&derivative(0), &cross(derivative(1), derivative(2)));
                assert!((actual - measurement[0]).abs() < 1e-7);
                assert_eq!(measurement[2], if actual <= 0. { 1. } else { 0. });
                if i == 0 && target[0] == 0. {
                    assert!(actual < 0.);
                }
            }
        }
    }

    #[test]
    fn bent_chain_preserves_endpoints_and_cross_section() {
        let mut p = [
            -2., 0., 0., 0., 0., 0., 2., 0., 0., 0., 2., 0., 0., 0., 0., 10., 4., 2., 1., -0.5, 0.,
            0., 0., 0., 0., 0.5, 0., 0., 0., 0.5, 0.,
        ];
        assert_eq!(run(&mut p), 0);
        for (v, w) in p[19..28].iter().zip([-0.5, 0., 0., 0., 0., 0., 0., 1., 0.]) {
            assert!((v - w).abs() < 1e-12);
        }
        assert!((length([4. * p[28], 2. * p[29], p[30]]) - 1.).abs() < 1e-12);
        p[9] = 10.;
        assert_eq!(run(&mut p), -2);
        assert_eq!(run(&mut p[..30]), -1);
    }
}
