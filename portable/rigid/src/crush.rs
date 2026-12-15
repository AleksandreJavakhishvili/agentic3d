//! Body-local deformation after the rigid solver has applied its impulses.
//! SI units. Never apply these impulses to the rigid body again.
use crate::{
    dot,
    geometry::{add, cross, local, norm2, sub, vec3, Q, V},
};

// Shared by the single-zone ABI and the coupled body ABI.
fn indent(h: &mut [f64], points: &mut [f64], budget: f64) -> i32 {
    let [j, m, share, y, k, limit, prev, r, cx, cy, cz, nx, ny, nz, _]: [f64; 15] =
        h[..].try_into().unwrap();
    if j < 0.
        || m <= 0.
        || !(0.0..=1.).contains(&share)
        || y <= 0.
        || k < 0.
        || limit <= 0.
        || !(0.0..=limit).contains(&prev)
        || r <= 0.
        || (nx * nx + ny * ny + nz * nz - 1.).abs() > 1e-6
    {
        return -1;
    }

    let start = y + k * prev;
    // Stable positive root of work = start*d + k*d^2/2.
    let delta =
        (2. * budget / (start + libm::sqrt(start * start + 2. * k * budget))).min(limit - prev);
    let total = prev + delta;
    h[6] = total;
    h[14] = delta * (start + 0.5 * k * delta);
    if !budget.is_finite() || !h[14].is_finite() {
        return -1;
    }
    if delta == 0. {
        return (points.len() / 3) as i32;
    }
    for v in points.chunks_exact_mut(3) {
        let (x, y, z) = (v[0] - cx, v[1] - cy, v[2] - cz);
        let s = x * nx + y * ny + z * nz;
        let lateral = (x * x + y * y + z * z - s * s).max(0.) / (r * r);
        // Large footprint near the contact, taper toward the safety cell.
        let w = (1. - lateral * lateral).max(0.);
        let t = (s / (limit * 1.85)).clamp(0., 1.);
        let push = delta * w * (1. - t * t * (3. - 2. * t));
        let fold = push * (0.18 * libm::sin(11. * t) + 0.3 * t);
        v[0] += nx * push + x * fold / r;
        v[1] += ny * push + y * fold / r;
        v[2] += nz * push + (z + 0.35 * r) * fold / r;
    }
    if points.iter().any(|x| !x.is_finite()) {
        return -1;
    }
    (points.len() / 3) as i32
}

/// Local plastic indentation, SI. The caller supplies the normal impulse and
/// effective mass from a completed collision, never a second collision impulse.
/// Header: J, m_eff, absorbed fraction, yield N, hardening N/m, max depth,
/// previous depth, radius, contact xyz, inward normal xyz, output work.
/// Remaining triples are the current positions in the same frame as the contact.
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() < 15 || p.len() % 3 != 0 || !p.iter().all(|v| v.is_finite()) {
        return -1;
    }
    let (h, points) = p.split_at_mut(15);
    let budget = h[2] * h[0] * h[0] / (2. * h[1]);
    indent(h, points, budget)
}

// Header: count, mass, local COM, principal moments and local quaternion,
// body orientation, world linear/angular velocity. Each 18-value row holds
// the 15-value indent header, effective kg, closing speed, energy.
const ROW: usize = 18;
pub fn body(packet: &mut [f64]) -> i32 {
    let Some((h, data)) = packet.split_first_chunk_mut::<22>() else {
        return -1;
    };
    let n = h[0] as usize;
    if n == 0
        || n > 256
        || n as f64 != h[0]
        || data.len() < ROW * n
        || (data.len() - ROW * n) % 3 != 0
        || !h.iter().chain(data.iter()).all(|x| x.is_finite())
        || h[1] <= 0.
        || h[5..8].iter().any(|&x| x <= 0.)
    {
        return -1;
    }
    let (rows, points) = data.split_at_mut(n * ROW);
    let center = vec3(&h[2..]);
    let axes: Q = h[8..12].try_into().unwrap();
    let q: Q = h[12..16].try_into().unwrap();
    if [axes, q]
        .iter()
        .any(|v| (dot(v, v) + v[3] * v[3] - 1.).abs() > 1e-5)
    {
        return -1;
    }
    let v = local(q, vec3(&h[16..]));
    let spin = local(axes, local(q, vec3(&h[19..])));
    let rotational = |r: V| (0..3).map(|i| r[i] * r[i] / h[5 + i]).sum::<f64>();
    let mut linear = [0.; 3];
    let mut angular = [0.; 3];
    let mut allocated = 0.;
    for row in rows.chunks_exact_mut(ROW) {
        let j = row[0];
        let axis = vec3(&row[11..]);
        let arm = local(axes, cross(sub(vec3(&row[8..]), center), axis));
        let inverse = 1. / h[1] + rotational(arm);
        let closing = -dot(&axis, &v) - dot(&arm, &spin);
        row[1] = 1. / inverse;
        row[15] = row[1];
        row[16] = closing;
        row[17] = (j * (closing - 0.5 * j * inverse)).max(0.);
        allocated += row[17];
        linear = add(linear, axis, j);
        angular = add(angular, arm, j);
    }
    // Simultaneous impulses share kinetic energy. Include cross terms in
    // the cap so independent zones cannot spend the same energy twice.
    let loss = -dot(&linear, &v)
        - dot(&angular, &spin)
        - 0.5 * (norm2(linear) / h[1] + rotational(angular));
    if !loss.is_finite() || !allocated.is_finite() {
        return -1;
    }
    let factor = if allocated > 0. {
        (loss / allocated).clamp(0., 1.)
    } else {
        0.
    };
    for row in rows.chunks_exact_mut(ROW) {
        let budget = row[2] * row[17] * factor;
        if indent(&mut row[..15], points, budget) < 0 {
            return -1;
        }
    }
    n as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn plastic_work_and_locality() {
        let mut p = [
            10., 1., 1., 20., 20., 2., 0., 1., 0., 0., 0., 0., -1., 0., 0., 0., 0., 0., 2., 0., 0.,
        ];
        assert_eq!(run(&mut p), 2);
        assert!((p[14] - 50.).abs() < 1e-10);
        assert_eq!(p[16], -p[6]);
        assert_eq!(&p[18..], &[2., 0., 0.]);
        p[0] = 100.;
        assert_eq!(run(&mut p), 2);
        assert_eq!(p[6], 2.);
        assert!((p[14] - 30.).abs() < 1e-10);
        assert_eq!(run(&mut p), 2);
        assert_eq!(p[14], 0.);
        p[1] = 0.;
        assert_eq!(run(&mut p), -1);
    }

    #[test]
    fn impulse_at_offset_uses_rotational_inertia() {
        let mut p = [0.; 22 + ROW];
        p[..22].copy_from_slice(&[
            1., 2., 0., 0., 0., 1., 2., 4., 0., 0., 0., 1., 0., 0., 0., 1., 0., 3., 0., 0., 0., 0.,
        ]);
        p[22..37].copy_from_slice(&[
            2., 0., 1., 100., 0., 1., 0., 1., 2., 0., 0., 0., -1., 0., 0.,
        ]);
        assert_eq!(body(&mut p), 1);
        assert_eq!(p[37], 2. / 3.);
        assert_eq!(p[36], 3.);
        p[5] = 0.;
        assert_eq!(body(&mut p), -1);
        assert_eq!(body(&mut p[..12]), -1);
    }
}
