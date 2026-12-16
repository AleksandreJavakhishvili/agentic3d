//! Bounds on the first two derivatives of midpoint rotation over unit time.
//! Each row holds mass properties, orientation, spin, load and two outputs.
use super::{tensor, torque, PROPS};
use crate::{
    geometry::{cross, length, local, vec3},
    LIMIT,
};
const ROW: usize = PROPS + 12;

// Largest diagonal entry for primitives, Frobenius bound for assemblies.
pub(super) fn inverse_bound(p: &[f64]) -> f64 {
    if p[0] == 2. {
        p[13..22].iter().fold(0_f64, |a, &b| libm::hypot(a, b))
    } else {
        p[4].max(p[5]).max(p[6])
    }
}

pub(crate) fn bounds(p: &[f64], s: &[f64], h: f64) -> (f64, f64) {
    let q = s[..4].try_into().unwrap();
    let spin = vec3(&s[4..]);
    let moment = vec3(&s[7..]);
    let angle = length(spin) * h;
    if p[0] == 3. || p[0] == 4. {
        return (angle, angle * angle);
    }
    let w = local(q, spin);
    let momentum = tensor(p, w, false);
    if moment == [0.; 3] && cross(w, momentum) == [0.; 3] {
        return (angle, angle * angle);
    }
    // For exp([q]x) orthogonality gives ||R'|| <= |q'| and
    // ||R''|| <= |q''| + |q'|². Bound the half kick and midpoint first.
    let kick = length(torque(p, q, moment)) * h * h / 2.;
    let k = length(moment) * h / 2.;
    let m = length(momentum) + k;
    let q1 = angle / 2. + kick;
    let q2 = kick + q1 * q1;
    let inverse = inverse_bound(p);
    let w1 = h * inverse * (2. * q1 * m + k);
    let w2 = h * inverse * ((2. * q2 + 2. * q1 * q1) * m + 4. * q1 * k);
    let speed = (angle + w1).min(h * inverse * m) + w1;
    (speed, speed * speed + 2. * w1 + w2)
}

pub fn run(packet: &mut [f64]) -> i32 {
    let Some(([h, n], rows)) = packet.split_first_chunk_mut::<2>() else {
        return -1;
    };
    if !h.is_finite()
        || *h <= 0.
        || *n < 0.
        || n.fract() != 0.
        || *n as usize > LIMIT
        || *n as usize > rows.len() / ROW
    {
        return -1;
    }
    for row in rows.chunks_exact_mut(ROW).take(*n as usize) {
        if !row[..ROW - 2].iter().all(|x| x.is_finite())
            || !matches!(row[0], 0. | 1. | 2. | 3. | 4.)
        {
            return -1;
        }
        let (speed, curvature) = bounds(&row[..PROPS], &row[PROPS..], *h);
        if !speed.is_finite() || !curvature.is_finite() {
            return -1;
        }
        row[ROW - 2..].copy_from_slice(&[speed, curvature]);
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::rotate;

    #[test]
    fn loaded_asymmetric_turn_stays_within_speed_and_chord_bounds() {
        let mut packet = [0.; 2 + ROW];
        let h = 0.025;
        packet[..2].copy_from_slice(&[h, 1.]);
        packet[6..9].copy_from_slice(&[0.25, 0.75, 1.]);
        packet[2 + PROPS..2 + PROPS + 10]
            .copy_from_slice(&[0., 0., 0., 1., 3., -2., 1., 4., 2., -5.]);
        assert_eq!(run(&mut packet), 0);
        let [speed, curvature] = [packet[ROW], packet[ROW + 1]];
        let point = |t: f64| {
            let mut state = [0.; super::super::STATE];
            state[0] = 1.;
            state[13] = 1.;
            state[7..10].copy_from_slice(&[3., -2., 1.]);
            state[17..20].copy_from_slice(&[4., 2., -5.]);
            super::super::step(&packet[2..2 + PROPS], &mut state, h * t);
            rotate(state[10..14].try_into().unwrap(), [0., 0., 1.])
        };
        use crate::geometry::{add, sub};
        let start = point(0.);
        let delta = sub(point(1.), start);
        for i in 1..=64 {
            let u = i as f64 / 64.;
            let end = point(u);
            assert!(length(sub(end, point(u - 1. / 64.))) <= speed / 64.);
            assert!(length(sub(end, add(start, delta, u))) <= curvature / 8.);
        }
    }
}
