//! Response of up to two signed attachment points evaluated along one
//! or three axes. Points on a common body share a Jacobian. Summing
//! independent inverse masses would lose the cross terms for a couple.
use crate::{
    dot,
    geometry::{add, cross, sub, vec3},
    hypot, motion,
};

const ROOT: usize = 6 + motion::PROPS + 13;
const OUT: usize = 13 + 2 * ROOT;

// dt, node mass, root count, axis count, axes (9), two records
// (body index, signed weight, point, inverse mass, inertia record,
// position, velocity, spin, quaternion), then speeds (3), diagonal (3),
// and off-diagonal terms (nu, nv, uv) of the symmetric response.
pub fn response(p: &mut [f64]) -> i32 {
    if p.len() != OUT + 9
        || !matches!(p[2], 0. | 1. | 2.)
        || !matches!(p[3], 1. | 3.)
        || p[0] <= 0.
        || p[1] <= 0.
        || !p[..13 + ROOT * p[2] as usize].iter().all(|x| x.is_finite())
    {
        return -1;
    }
    let (input, out) = p.split_at_mut(OUT);
    let (dt, kg) = (input[0], input[1]);
    let records = &input[13..13 + ROOT * input[2] as usize];
    out.fill(0.);
    for k in 0..input[3] as usize {
        let n = vec3(&input[4 + 3 * k..]);
        let mut speed = 0.;
        let mut mass = 0.;
        let mut change = [0.; 3];
        for (index, row) in records.chunks_exact(ROOT).enumerate() {
            if index == 1 && row[0] == records[0] {
                continue;
            }
            let props = &row[6..6 + motion::PROPS];
            let state = &row[6 + motion::PROPS..];
            let position = vec3(state);
            let q = state[9..13].try_into().unwrap();
            let mut weight = 0.;
            let mut moment = [0.; 3];
            for root in records.chunks_exact(ROOT).filter(|r| r[0] == row[0]) {
                weight += root[1];
                let arm = sub(vec3(&root[2..]), position);
                moment = add(moment, cross(arm, n), root[1]);
            }
            speed += weight * dot(&n, &state[3..]) + dot(&moment, &state[6..]);
            let spin = motion::torque(props, q, moment);
            mass += weight * weight * row[5] + dot(&moment, &spin);
            if k < 2 && input[3] == 3. {
                change = add(change, n, kg * weight * weight * row[5]);
                for root in records.chunks_exact(ROOT).filter(|r| r[0] == row[0]) {
                    let arm = sub(vec3(&root[2..]), position);
                    change = add(change, cross(spin, arm), kg * root[1]);
                }
            }
        }
        out[k] = speed * dt;
        out[k + 3] = kg * mass;
        if input[3] == 3. {
            if k == 0 {
                out[6] = dot(&change, &input[7..]);
                out[7] = dot(&change, &input[10..]);
            } else if k == 1 {
                out[8] = dot(&change, &input[10..]);
            }
        }
    }
    if out.iter().all(|x| x.is_finite()) {
        0
    } else {
        -1
    }
}

// Inelastic Coulomb impulse. Eliminate the normal load to enforce
// closure even when the rotational response couples the three axes.
// Codes 0 stick, 1 slide, 2 ill-conditioned normal-only fallback.
pub fn friction(p: &mut [f64]) -> i32 {
    if p.len() != 13
        || !p[..10].iter().all(|x| x.is_finite())
        || p[0] >= 0.
        || p[3] < 0.
        || p[4] <= 0.
    {
        return -1;
    }
    let [normal, u, v, mu, nn, nu, nv, uu, uv, vv]: [f64; 10] = p[..10].try_into().unwrap();
    let load = -normal / nn;
    if !load.is_finite() {
        return -1;
    }
    p[10..].copy_from_slice(&[load, 0., 0.]);
    if mu == 0. {
        return 1;
    }
    let a = uu - nu * nu / nn;
    let b = uv - nu * nv / nn;
    let d = vv - nv * nv / nn;
    let x = u + nu * load;
    let y = v + nv * load;
    if !(a > 0. && d > 0. && a * d > b * b) {
        return 2;
    }
    let trial = |lambda: f64| {
        let (f, g) = (a + lambda, d + lambda);
        let det = f * g - b * b;
        let j = (b * y - g * x) / det;
        let k = (b * x - f * y) / det;
        let n = load - (nu * j + nv * k) / nn;
        (n.is_finite() && j.is_finite() && k.is_finite() && hypot(j, k) <= mu * n)
            .then_some([n, j, k])
    };
    if let Some(stick) = trial(0.) {
        p[10..].copy_from_slice(&stick);
        return 0;
    }
    if nu == 0. && nv == 0. && b == 0. && a == d {
        let scale = -mu * load / hypot(x, y);
        if !(x * scale).is_finite() || !(y * scale).is_finite() {
            return 2;
        }
        p[11] = x * scale;
        p[12] = y * scale;
        return 1;
    }
    // For sliding, final slip is -lambda times the tangent impulse.
    let mut lo = 0.;
    let mut hi = 2. * hypot(x, y) * (1. / mu + hypot(nu, nv) / nn) / load;
    let mut best = trial(hi);
    for _ in 0..48 {
        let mid = (lo + hi) * 0.5;
        if let Some(result) = trial(mid) {
            hi = mid;
            best = Some(result)
        } else {
            lo = mid
        }
    }
    if let Some(result) = best {
        p[10..].copy_from_slice(&result);
        1
    } else {
        2
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn axial_couple_and_locked_rotation() {
        let mut p = [0.; OUT + 9];
        p[..7].copy_from_slice(&[1., 1., 1., 1., 1., 0., 0.]);
        let row = &mut p[13..13 + ROOT];
        row[..13].copy_from_slice(&[0., 1., 0., 2., 0., 0.5, 0., 0., 0., 1., 1., 1., 0.25]);
        row[ROOT - 1] = 1.;
        assert_eq!(response(&mut p), 0);
        assert_eq!(p[OUT + 3], 1.5);
        p[19] = 3.;
        assert_eq!(response(&mut p), 0);
        assert_eq!(p[OUT + 3], 0.5);
        assert_eq!(response(&mut p[..OUT]), -1);
    }
    #[test]
    fn point_cone_clamps_isotropic_sliding_and_reports_singular_input() {
        let mut p = [-2., 3., 4., 0.5, 2., 0., 0., 1., 0., 1., 0., 0., 0.];
        assert_eq!(friction(&mut p), 1);
        assert_eq!(p[10], 1.);
        assert!((hypot(p[11], p[12]) - 0.5).abs() < 1e-14);
        p[8] = 1.;
        assert_eq!(friction(&mut p), 2);
        assert_eq!(p[10..], [1., 0., 0.]);
        p[4] = 0.;
        assert_eq!(friction(&mut p), -1);
    }
}
