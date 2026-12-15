//! Local plastic indentation, SI. The caller supplies the normal impulse and
//! effective mass from a completed collision, never a second collision impulse.
//! Header: J, m_eff, absorbed fraction, yield N, hardening N/m, max depth,
//! previous depth, radius, contact xyz, inward normal xyz, output work.
//! Remaining triples are the current positions in the same frame as the contact.
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() < 15 || p.len() % 3 != 0 || !p.iter().all(|v| v.is_finite()) {
        return -1;
    }
    let (h, points) = p.split_at_mut(15);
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
    let budget = share * j * j / (2. * m);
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
}
