//! Midpoint pose contribution from sustained contact friction. Free motion
//! already accounted for gravity. Impacts must retain their impulse timing.
use super::{normalize, turn};
use crate::{
    dot,
    geometry::{add, cross, length, norm2, rotate, scale, sub, vec3, V},
    LIMIT,
};

fn tangent(v: V, n: V) -> V {
    add(v, n, -dot(&v, &n) / norm2(n))
}

pub fn run(p: &mut [f64]) -> i32 {
    // h, active rows, then signed radius (+ sphere, - cylinder, 0 midpoint only), normal, predicted
    // velocity/spin, solved velocity/spin, acceleration, position, quaternion, friction.
    const ROW: usize = 27;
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
        if !r.iter().all(|v| v.is_finite()) || r[26] < 0. {
            return -1;
        }
        let radius = r[0].abs();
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
        let dv = tangent(sub(velocity, predicted), n);
        let mut displacement = scale(dv, h * 0.5);
        let mut rotation = scale(dw, h * 0.5);
        let axis = rotate(q, [0., 0., 1.]);
        let cylinder = r[0] <= 0.;
        let inverse_k = if cylinder { 2. } else { 2.5 };
        let adjustment = || {
            if radius == 0.
                || (cylinder && (dot(&axis, &n).abs() > 1e-8 || length(cross(axis, before)) > 1e-8))
            {
                return None;
            }
            let acceleration = vec3(&r[16..]);
            let start = add(predicted, acceleration, -h);
            let slip = |v, w| tangent(add(v, cross(w, n), -radius), n);
            let initial = slip(start, before);
            if norm2(initial) > 1e-16 || norm2(slip(velocity, spin)) > 1e-16 {
                // A sliding impulse can be distributed over the step only
                // for sustained support and a known straight slip direction.
                let load = -dot(&acceleration, &n);
                if load <= 0.
                    || r[26] <= 0.
                    || dot(&start, &n).abs() > 1e-8
                    || dot(&velocity, &n).abs() > 1e-8
                {
                    return None;
                }
                let a = tangent(acceleration, n);
                let speed = length(initial);
                let direction = if speed > 1e-8 {
                    scale(initial, 1. / speed)
                } else if length(a) > 0. {
                    scale(a, 1. / length(a))
                } else {
                    return None;
                };
                if length(cross(direction, a)) > 1e-8 * length(a).max(1.) {
                    return None;
                }
                let kinetic = scale(direction, -load * r[26]);
                // With I = k m R², slip changes by (1 + 1/k) times
                // the center's velocity change due to friction.
                let braking = (1. + inverse_k) * load * r[26] - dot(&direction, &a);
                let slide = if braking > 0. {
                    (speed / braking).min(h)
                } else {
                    h
                };
                let rolling = scale(a, -1. / (1. + inverse_k));
                if slide < h && length(rolling) > load * r[26] {
                    return None;
                }
                let expected = add(scale(kinetic, slide), rolling, h - slide);
                if length(sub(dv, expected)) > 1e-8
                    || length(add(dw, cross(n, dv), inverse_k / radius)) > 1e-8
                {
                    return None;
                }
                // The first phase acts earlier than the mean impulse. Its
                // extra displacement is (a1-a2) t1 t2 / 2.
                return Some(scale(sub(kinetic, rolling), slide * (h - slide) * 0.5));
            }
            Some([0.; 3])
        };
        if let Some(extra) = adjustment() {
            displacement = add(displacement, extra, 1.);
            rotation = add(rotation, cross(n, extra), -inverse_k / radius);
        } else if !cylinder {
            continue;
        }
        if cylinder {
            rotation = scale(axis, dot(&rotation, &axis));
        }
        let position = add(vec3(&r[19..]), displacement, 1.);
        r[19..22].copy_from_slice(&position);
        if rotation != [0.; 3] {
            r[22..26].copy_from_slice(&normalize(turn(q, rotation, 1.)));
        }
    }
    count as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rolling_step_requires_a_unit_normal_and_no_final_slip() {
        let mut p = [0.; 29];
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
