//! Analytic two-link IK. Packet = root, target, pole point, lengths, output joint.
//! The intersection of two spheres is a circle. Project the pole onto its plane.
use crate::geometry::{add, length, scale, sub, vec3};

pub fn run(p: &mut [f64]) -> i32 {
    if p.len() != 14 || !p[..11].iter().all(|v| v.is_finite()) {
        return -1;
    }
    let (a, b) = (p[9], p[10]);
    if a <= 0. || b <= 0. {
        return -1;
    }
    let root = vec3(p);
    let ray = sub(vec3(&p[3..]), root);
    let pole = sub(vec3(&p[6..]), root);
    let d = length(ray);
    let tol = (a + b) * 1e-12;
    if d > a + b + tol || d < (a - b).abs() - tol {
        return -2;
    }
    if d <= tol {
        return -3;
    }
    let axis = scale(ray, 1. / d);
    let along = 0.5 * (d + (a - b) * (a + b) / d);
    let center = add(root, axis, along);
    let radial = add(pole, axis, -crate::dot(&axis, &pole));
    let r = length(radial);
    let joint = if (d - a - b).abs() <= tol || (d - (a - b).abs()).abs() <= tol {
        center
    } else {
        if r <= tol.max(length(pole) * 1e-12) {
            return -3;
        }
        let height = ((a - along) * (a + along)).max(0.).sqrt();
        add(center, radial, height / r)
    };
    if !joint.iter().all(|x| x.is_finite()) {
        return -1;
    }
    p[11..].copy_from_slice(&joint);
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn translated_chains_reconstruct_their_joint_across_scales() {
        for scale_factor in [0.001, 1., 1000.] {
            for angle in 1..180 {
                let theta = (angle as f64).to_radians();
                let root = scale([1., -3., 4.], scale_factor);
                let joint = add(root, [0.6, 0., 0.8], 3. * scale_factor);
                let delta = add(
                    scale([0.6, 0., 0.8], theta.cos()),
                    [0., 1., 0.],
                    theta.sin(),
                );
                let end = add(joint, delta, 2. * scale_factor);
                let mut p = [0.; 14];
                p[..3].copy_from_slice(&root);
                p[3..6].copy_from_slice(&end);
                p[6..9].copy_from_slice(&joint);
                p[9] = 3. * scale_factor;
                p[10] = 2. * scale_factor;
                assert_eq!(run(&mut p), 0);
                assert!(length(sub(vec3(&p[11..]), joint)) < scale_factor * 1e-10);
            }
        }
    }

    #[test]
    fn malformed_inputs_leave_output_untouched() {
        let mut p = [1.; 14];
        assert_eq!(run(&mut p[..13]), -1);
        p[9] = 0.;
        assert_eq!(run(&mut p), -1);
        p[9] = f64::NAN;
        assert_eq!(run(&mut p), -1);
        assert_eq!(p[11..], [1.; 3]);
    }
}
