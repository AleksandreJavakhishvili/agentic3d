//! Interpolate uniformly spaced authored vector keys with a C2 cubic.
//! Packet: key count, subdivisions per span, periodic flag, followed by
//! packed XYZ keys and space for the expanded output (overwrites input).
use crate::mesh_packet::integer;

fn interpolate(p: &mut [f64]) -> Option<()> {
    let (h, values) = p.split_at_mut_checked(3)?;
    let n = integer(h[0])?;
    let steps = integer(h[1])?;
    let periodic = match h[2] {
        0. => false,
        1. => true,
        _ => return None,
    };
    if !(3..=1024).contains(&n) || !(2..=1024).contains(&steps) {
        return None;
    }
    let count = (n - 1) * steps + 1;
    if count > 1024 || values.len() != count * 3 {
        return None;
    }
    let input = values[..n * 3].to_vec();
    if input.iter().any(|v| !v.is_finite() || v.abs() > 10000.)
        || (periodic && input[..3] != input[3 * (n - 1)..])
    {
        return None;
    }
    // At a knot 6P_i = C_(i-1) + 4C_i + C_(i+1). Jacobi contracts
    // by 1/2 per step. Natural ends fix C=P. Periodic ends share C_0.
    let mut c = input.clone();
    let mut next = c.clone();
    for _ in 0..56 {
        for k in (if periodic { 0 } else { 3 })..(n - 1) * 3 {
            let left = if k < 3 { k + 3 * (n - 2) } else { k - 3 };
            next[k] = (6. * input[k] - c[left] - c[k + 3]) * 0.25;
        }
        if periodic {
            next.copy_within(0..3, 3 * (n - 1));
        }
        std::mem::swap(&mut c, &mut next);
    }
    for i in 0..count {
        let knot = i / steps;
        let t = (i % steps) as f64 / steps as f64;
        let u = 1. - t;
        for j in 0..3 {
            let k = knot * 3 + j;
            let v = if i % steps == 0 {
                input[k]
            } else {
                // P-C equals the second derivative in knot units divided by six.
                u * input[k]
                    + t * input[k + 3]
                    + (u * u * u - u) * (input[k] - c[k])
                    + (t * t * t - t) * (input[k + 3] - c[k + 3])
            };
            if !v.is_finite() || v.abs() > 10000. {
                return None;
            }
            values[3 * i + j] = v;
        }
    }
    Some(())
}
pub fn run(p: &mut [f64]) -> i32 {
    if interpolate(p).is_some() {
        0
    } else {
        -1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn natural_and_periodic_knots() {
        for (mode, expected) in [(0., 0.6875), (1., 0.5)] {
            let mut p = [
                3., 2., mode, 0., 0., 0., 1., 2., 0., 0., 0., 0., 0., 0., 0., 0., 0., 0.,
            ];
            assert_eq!(run(&mut p), 0);
            assert_eq!(p[6], expected);
            assert_eq!(p[12], expected);
            assert_eq!(&p[9..12], &[1., 2., 0.]);
            assert_eq!(&p[15..], &[0.; 3]);
        }
    }
    #[test]
    fn reject_bad_capacity_and_open_loop() {
        let mut p = [
            3., 2., 1., 0., 0., 0., 1., 2., 0., 0., 0., 1., 0., 0., 0., 0., 0., 0.,
        ];
        assert_eq!(run(&mut p), -1);
        p[2] = 0.;
        assert_eq!(run(&mut p[..17]), -1);
        assert_eq!(run(&mut []), -1);
    }
}
