//! Midpoint pose contribution from sustained contact friction. Free motion
//! already accounted for gravity. Impacts must retain their impulse timing.
use super::{normalize, turn};
use crate::{
    dot,
    geometry::{add, cross, norm2, rotate, scale, sub, vec3, V},
    LIMIT,
};

fn tangent(v: V, n: V) -> V {
    add(v, n, -dot(&v, &n) / norm2(n))
}

pub fn run(p: &mut [f64]) -> i32 {
    // h, active rows, then radius (zero for a cylinder), normal, predicted
    // velocity/spin, solved velocity/spin, acceleration, position, quaternion.
    const ROW: usize = 26;
    let Some((header, rows)) = p.split_first_chunk_mut::<2>() else {
        return -1;
    };
    let [h, count] = *header;
    if !(h > 0. && h.is_finite())
        || !(0. ..=LIMIT as f64).contains(&count)
        || count.fract() != 0.
        || count as usize * ROW > rows.len()
    {
        return -1;
    }
    for r in rows.chunks_exact_mut(ROW).take(count as usize) {
        if !r.iter().all(|v| v.is_finite()) || r[0] < 0. {
            return -1;
        }
        let radius = r[0];
        let n = vec3(&r[1..]);
        if (norm2(n) - 1.).abs() > 1e-6 {
            return -1;
        }
        let predicted = vec3(&r[4..]);
        let before = vec3(&r[7..]);
        let velocity = vec3(&r[10..]);
        let spin = vec3(&r[13..]);
        let q = [r[22], r[23], r[24], r[25]];
        let dw = sub(spin, before);
        let correction = if radius > 0. {
            // A rolling sphere can change its spin axis. Require zero slip
            // at both ends so an impulse arresting a slide is never spread.
            let start = add(predicted, vec3(&r[16..]), -h);
            let slip = |v, w| norm2(tangent(add(v, cross(w, n), -radius), n));
            if slip(start, before) > 1e-16 || slip(velocity, spin) > 1e-16 {
                continue;
            }
            dw
        } else {
            let axis = rotate(q, [0., 0., 1.]);
            scale(axis, dot(&dw, &axis))
        };
        let dv = tangent(sub(velocity, predicted), n);
        let position = add(vec3(&r[19..]), dv, h * 0.5);
        r[19..22].copy_from_slice(&position);
        if correction != [0.; 3] {
            r[22..26].copy_from_slice(&normalize(turn(q, correction, h * 0.5)));
        }
    }
    count as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rolling_step_requires_a_unit_normal_and_no_final_slip() {
        let mut p = [0.; 28];
        p[..3].copy_from_slice(&[0.01, 1., 10.]);
        p[27] = 1.;
        assert_eq!(run(&mut p), -1);
        p[5] = 1.;
        p[12] = 2.;
        // Starting at rest and ending in slip cannot use a rolling step.
        let initial = p;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p, initial);
        p[16] = 0.2;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[21], 0.01);
        assert!((p[25] - 0.0005_f64.sin()).abs() < 1e-15);
    }
}
