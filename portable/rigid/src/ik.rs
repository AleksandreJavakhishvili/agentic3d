//! Analytic two-link IK. Packet = root, target, pole point, lengths, output joint.
//! The intersection of two spheres is a circle. Project the pole onto its plane.
use crate::geometry::{add, cross, frame_axes, length, scale, sub, vec3, V};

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

pub(super) fn local_target(axes: [V; 3], matrix: &[f64], target: V) -> V {
    let offset = sub(target, vec3(&matrix[12..]));
    axes.map(|axis| crate::dot(&axis, &offset))
}

// Rotate the pole about the live root-to-target line. The radial part
// chooses the joint on the IK circle. Neither segment length changes.
// [angle degrees, start, end, local root, first hit, last hit] then rows of
// [time, world target, local pole, column-major part matrix].
pub fn swivel(packet: &mut [f64]) -> i32 {
    if packet.len() < 8 + 2 * 23
        || (packet.len() - 8) % 23 != 0
        || !packet.iter().all(|x| x.is_finite())
    {
        return -1;
    }
    let (degrees, start, end) = (packet[0], packet[1], packet[2]);
    if degrees.abs() > 180. || start < 0. || end <= start {
        return -1;
    }
    let root = vec3(&packet[3..]);
    let (first, last) = (packet[6], packet[7]);
    if first <= start || last < first || last >= end {
        return -1;
    }
    // Leave a quarter of the spare time on each side for a moving
    // obstacle to exit the new path before the limb returns.
    let rise = 0.75 * (first - start);
    let fall = 0.75 * (end - last);
    let mut prev = -1.;
    for row in packet[8..].chunks_exact_mut(23) {
        let time = row[0];
        if time <= prev || time < 0. {
            return -1;
        }
        prev = time;
        if time <= start || time >= end || degrees == 0. {
            continue;
        }
        let matrix = &row[7..];
        let Some(axes) = frame_axes(matrix, true) else {
            return -1;
        };
        let target = local_target(axes, matrix, vec3(&row[1..]));
        let ray = sub(target, root);
        let d = length(ray);
        if d <= 1e-12 || !d.is_finite() {
            return -3;
        }
        let axis = scale(ray, 1. / d);
        let pole = sub(vec3(&row[4..]), root);
        let radial = add(pole, axis, -crate::dot(&axis, &pole));
        if length(radial) <= 1e-12 * length(pole).max(1.) {
            return -3;
        }
        // Smooth rise and fall, preserving the original boundary keys.
        let u = ((time - start) / rise).min((end - time) / fall).min(1.);
        let gain = (std::f64::consts::FRAC_PI_2 * u).sin().powi(2);
        let (sin, cos) = (degrees.to_radians() * gain).sin_cos();
        let rotated = add(
            add(vec3(&row[4..]), radial, cos - 1.),
            cross(axis, radial),
            sin,
        );
        if !rotated.iter().all(|x| x.is_finite()) {
            return -1;
        }
        row[4..7].copy_from_slice(&rotated);
    }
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
    fn swivel_tracks_world_target_and_preserves_ik_radius() {
        let mut packet = vec![90., 0., 1., 1., 0., 0., 0.4, 0.6];
        // Rotated, translated, nonuniformly scaled mesh. The world endpoint
        // corresponds to [5,0,0] in local millimetres.
        for t in [0., 0.5, 1.] {
            packet.extend([
                t, 10., 25., 30., 3., 2., 0., 0., 2., 0., 0., -3., 0., 0., 0., 0., 0., 4., 0., 10.,
                20., 30., 1.,
            ]);
        }
        let original = packet.clone();
        assert_eq!(swivel(&mut packet), 0);
        assert_eq!(packet[..31], original[..31]);
        assert_eq!(packet[54..], original[54..]);
        assert!(length(sub(vec3(&packet[35..]), [3., 0., 2.])) < 1e-12);
        let mut ik = [1., 0., 0., 5., 0., 0., 0., 0., 0., 3., 3., 0., 0., 0.];
        ik[6..9].copy_from_slice(&packet[35..38]);
        assert_eq!(run(&mut ik), 0);
        assert!(length(sub(vec3(&ik[11..]), [3., 0., 5f64.sqrt()])) < 1e-12);
        packet[35..38].copy_from_slice(&[3., 0., 0.]);
        assert_eq!(swivel(&mut packet), -3);
        packet.pop();
        assert_eq!(swivel(&mut packet), -1);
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
