//! Three sample times, plane Z, gravity, then 14 output slots.
//! Each load has kg, rotation flag, column-major inertia, three positions
//! and three orientations (xyzw), in chronological order.
use crate::geometry::{add, cross, lerp, local, quat, rotate, scale, short_arc_spin, sub, vec3, V};

const HEADER: usize = 21;
const ROW: usize = 32;

fn spin_torque(row: &[f64], left: f64, right: f64) -> Result<V, i32> {
    let current = quat(&row[24..]);
    let (first, a) = short_arc_spin(quat(&row[20..]), current, left);
    let (second, b) = short_arc_spin(current, quat(&row[28..]), right);
    if first.max(second) >= std::f64::consts::PI - 1e-7 {
        return Err(-3);
    }
    // Opposite interval weights interpolate velocity at the central sample.
    // Evaluate Euler's equation in body axes, then convert to world N mm.
    let omega = local(current, lerp(a, b, left / (left + right)));
    let alpha = local(current, scale(sub(b, a), 2. / (left + right)));
    let m = &row[2..11];
    let inertia = |v| crate::geometry::mat_vec(m, v);
    let torque = add(inertia(alpha), cross(omega, inertia(omega)), 1.);
    Ok(scale(rotate(current, torque), 0.001))
}

pub fn run(packet: &mut [f64]) -> i32 {
    if packet.len() < HEADER + ROW || (packet.len() - HEADER) % ROW != 0 {
        return -1;
    }
    let (header, rows) = packet.split_at_mut(HEADER);
    let left = header[1] - header[0];
    let right = header[2] - header[1];
    if !(left > 0. && right > 0. && left.is_finite() && right.is_finite()) {
        return -2;
    }
    let gravity = vec3(&header[4..]);
    let origin = [rows[14], rows[15], header[3]];
    let mut force = [0.; 3];
    let mut moment = [0.; 3];
    let mut spin = [0.; 3];
    for row in rows.chunks_exact(ROW) {
        if !matches!(row[1], 0. | 1.) || !row.iter().all(|x| x.is_finite()) || row[0] <= 0. {
            return -1;
        }
        // Keep separate lever arms, even when opposing forces cancel.
        let p = vec3(&row[14..]);
        let incoming = scale(sub(p, vec3(&row[11..])), 1. / left);
        let outgoing = scale(sub(vec3(&row[17..]), p), 1. / right);
        let acceleration = scale(sub(outgoing, incoming), 2. / (left + right));
        let reaction = scale(sub(acceleration, gravity), row[0] / 1000.);
        force = add(force, reaction, 1.);
        moment = add(moment, cross(sub(p, origin), reaction), 1.);
        if row[1] == 1. {
            match spin_torque(row, left, right) {
                Ok(torque) => spin = add(spin, torque, 1.),
                Err(code) => return code,
            }
        }
    }
    moment = add(moment, spin, 1.);
    let [x, y, normal] = force;
    let shear = crate::hypot(x, y);
    if !force.iter().all(|x| x.is_finite()) || !shear.is_finite() {
        return -4;
    }
    let ratio = if normal > 0. { shear / normal } else { 0. };
    if !ratio.is_finite() {
        return -5;
    }
    if !moment.iter().all(|x| x.is_finite()) {
        return -6;
    }
    // At the pressure center only the yaw moment remains.
    let mut projection = [0.; 3];
    if normal > 0. {
        let dx = -moment[1] / normal;
        let dy = moment[0] / normal;
        projection = [origin[0] + dx, origin[1] + dy, moment[2] - dx * y + dy * x];
        if !projection.iter().all(|x| x.is_finite()) {
            return -7;
        }
    }
    header[7..10].copy_from_slice(&force);
    header[10] = shear;
    header[11] = ratio;
    header[12..15].copy_from_slice(&moment);
    header[15..18].copy_from_slice(&spin);
    header[18..21].copy_from_slice(&projection);
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pressure_center_and_loss_of_contact() {
        let mut p = [0.; HEADER + ROW];
        p[..7].copy_from_slice(&[0., 1., 3., 2., -1500., -2000., -5000.]);
        p[HEADER] = 2.;
        for point in p[HEADER + 11..HEADER + 20].chunks_exact_mut(3) {
            point.copy_from_slice(&[4., 5., 12.]);
        }
        assert_eq!(run(&mut p), 0);
        assert_eq!(&p[7..12], &[3., 4., 10., 5., 0.5]);
        assert_eq!(&p[12..15], &[-40., 30., 0.]);
        assert_eq!(&p[18..21], &[1., 1., 0.]);
        p[6] = 0.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(&p[18..21], &[0.; 3]);
        assert_eq!(&p[12..15], &[-40., 30., 0.]);
    }

    #[test]
    fn rejects_bad_rows_spacing_and_ambiguous_rotation() {
        let mut p = [0.; HEADER + ROW];
        assert_eq!(run(&mut p[..HEADER]), -1);
        assert_eq!(run(&mut p[1..]), -1);
        assert_eq!(run(&mut p), -2);
        p[1] = 1.;
        p[2] = 2.;
        let r = &mut p[HEADER..];
        r[0] = 1.;
        r[1] = 1.;
        r[23] = 1.;
        r[27] = 1.;
        r[28] = 1.;
        assert_eq!(run(&mut p), -3);
        p[HEADER + 1] = 2.;
        assert_eq!(run(&mut p), -1);
    }
}
