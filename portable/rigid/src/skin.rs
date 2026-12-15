//! Local mm root, joint, tip, target, pole, blend, dimensions, then normalized xyz triples.
use crate::geometry::{add, cross, length, normalized, rotate, sub, vec3, Q, V};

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

pub fn run(p: &mut [f64]) -> i32 {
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
        return 0;
    }
    let q = arc(u, normalized(sub(posed, root)));
    let mut r = arc(v, normalized(sub(target, posed)));
    if (0..4).map(|i| q[i] * r[i]).sum::<f64>() < 0. {
        r = r.map(|x| -x);
    }
    for xyz in p[19..].chunks_exact_mut(3) {
        let offset = std::array::from_fn(|i| xyz[i] * dims[i] - joint[i]);
        let t = (0.5 + 0.5 * crate::dot(&offset, &axis) / width).clamp(0., 1.);
        let weight = t * t * (3. - 2. * t);
        // Both rotations pivot about the shared joint. Blend on the unit
        // sphere to avoid shrinking the cross section at the hinge.
        let blend = unit(std::array::from_fn(|i| q[i] + weight * (r[i] - q[i])));
        let point = add(posed, rotate(blend, offset), 1.);
        for i in 0..3 {
            xyz[i] = point[i] / dims[i];
            if !xyz[i].is_finite() {
                return -1;
            }
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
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
