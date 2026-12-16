//! Compare rigid world poses on a common time grid. Capture matrices map
//! local coordinates to millimetres. Box axes keep orientation and size.
use super::{add, integer, length, scale, sub, take, vec3, Frame};

fn bounds(matrix: &[f64], b: &[f64]) -> Option<Frame> {
    let lo = vec3(b);
    let half = scale(sub(vec3(&b[3..]), lo), 0.5);
    if half.iter().any(|s| *s < 0.) {
        return None;
    }
    let mut f = Frame {
        origin: vec3(&matrix[12..]),
        axes: std::array::from_fn(|k| vec3(&matrix[4 * k..])),
    };
    f.origin = f.at(f.origin, add(lo, half, 1.));
    for (axis, h) in f.axes.iter_mut().zip(half) {
        *axis = scale(*axis, h);
    }
    Some(f)
}

// [objects, samples, checks], each object's two bounds, two sample-major
// matrix arrays, then [object, first, last, mode, gain, tolerance] per check.
fn measure(mut p: &[f64]) -> Option<Vec<f64>> {
    if !p.iter().all(|x| x.is_finite()) {
        return None;
    }
    let h = take(&mut p, 3)?;
    let (n, t, r) = (integer(h[0])?, integer(h[1])?, integer(h[2])?);
    if !(1..=256).contains(&n)
        || !(2..=4096).contains(&t)
        || n * t > 76800
        || !(1..=512).contains(&r)
    {
        return None;
    }
    let boxes = take(&mut p, 12 * n)?;
    let before = take(&mut p, 16 * n * t)?;
    let after = take(&mut p, 16 * n * t)?;
    if p.len() != 6 * r {
        return None;
    }
    let mut output = vec![0.; 4 * r];
    for (rule, row) in p.chunks_exact(6).zip(output.chunks_exact_mut(4)) {
        let (id, first, last, mode) = (
            integer(rule[0])?,
            integer(rule[1])?,
            integer(rule[2])?,
            integer(rule[3])?,
        );
        if id >= n || first > last || last >= t || mode > 2 || rule[5] < 0. {
            return None;
        }
        let b = &boxes[12 * id..];
        let at = |i| 16 * (n * i + id);
        let anchor = bounds(&before[at(first)..], b)?.origin;
        row[1] = first as f64;
        for i in first..=last {
            let mut expected = bounds(&before[at(i)..], b)?;
            let actual = bounds(&after[at(i)..], &b[6..])?;
            if mode == 2 {
                expected.origin = actual.origin;
            } else if rule[4] != 1. {
                expected.origin = add(anchor, sub(expected.origin, anchor), rule[4]);
            }
            let error = if mode == 1 {
                length(sub(actual.origin, expected.origin))
            } else {
                actual.box_drift([0.; 3], [1.; 3], expected)
            };
            if !error.is_finite() {
                return None;
            }
            if error > row[0] {
                row[0] = error;
                row[1] = i as f64;
            }
            if error > rule[5] {
                if row[2] == 0. {
                    row[3] = i as f64;
                }
                row[2] += 1.;
            }
        }
    }
    Some(output)
}

pub fn run(packet: &mut [f64]) -> i32 {
    let Some(result) = measure(packet) else {
        return -1;
    };
    packet[..result.len()].copy_from_slice(&result);
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn displaced_origin_and_basis_are_independent() {
        let mut p = vec![
            1., 2., 3., -1., -1., -1., 1., 1., 1., -1., -1., -1., 1., 1., 1.,
        ];
        for (x, z) in [(3., 1.), (9., 1.), (3., 1.), (6., 2.)] {
            p.extend([1., 0., 0., 0., 0., 1., 0., 0., 0., 0., z, 0., x, 0., 0., 1.]);
        }
        for mode in [0., 1., 2.] {
            p.extend([0., 0., 1., mode, 0.5, 0.01]);
        }
        assert_eq!(
            measure(&p).unwrap(),
            [1., 1., 1., 1., 0., 0., 0., 0., 1., 1., 1., 1.]
        );
        p.pop();
        assert!(measure(&p).is_none());
    }
}
