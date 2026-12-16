//! Scale the deviation from the line between two fixed poses. A smooth
//! envelope can taper the correction near both ends of a dense track.
use crate::mesh_packet::integer;

// [gain, fade fraction, then tracks of (key count, rotation flag, (time,x,y,z)...) ].
// Caller supplies linear or eased vector keys, including both anchors.
fn apply(p: &mut [f64]) -> Option<()> {
    if p.len() < 16 || !p.iter().all(|x| x.is_finite()) {
        return None;
    }
    let (gain, fade) = (p[0], p[1]);
    if !(0.0..=4.).contains(&gain) || !(0.0..=0.5).contains(&fade) {
        return None;
    }
    let mut rest = &mut p[2..];
    while !rest.is_empty() {
        let (h, body) = rest.split_at_mut_checked(2)?;
        let count = integer(h[0])?;
        if !(3..=1024).contains(&count) || !(h[1] == 0. || h[1] == 1.) {
            return None;
        }
        let (keys, tail) = body.split_at_mut_checked(count * 4)?;
        rest = tail;
        let last = (count - 1) * 4;
        let duration = keys[last] - keys[0];
        if !duration.is_finite() || duration <= 0. {
            return None;
        }
        for k in (4..=last).step_by(4) {
            if keys[k] <= keys[k - 4] {
                return None;
            }
            let u = (keys[k] - keys[0]) / duration;
            let edge = if fade == 0. {
                1.
            } else {
                (u.min(1. - u) / fade).min(1.)
            };
            let weight = (gain - 1.) * edge * edge * (3. - 2. * edge);
            for j in 1..4 {
                if k != last {
                    let line = keys[j] + u * (keys[last + j] - keys[j]);
                    keys[k + j] += weight * (keys[k + j] - line);
                }
                let v = keys[k + j];
                if !v.is_finite()
                    || v.abs() > 10000.
                    || (h[1] == 1. && (v - keys[k - 4 + j]).abs() > 180.)
                {
                    return None;
                }
            }
        }
    }
    Some(())
}

pub fn run(p: &mut [f64]) -> i32 {
    if apply(p).is_some() {
        0
    } else {
        -1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nonuniform_timing_keeps_endpoint_drift_and_tapers_edits() {
        let mut p = [
            0., 0.5, 3., 0., 0., 0., 2., 3., 0.25, 6., 6., 3., 1., 8., 2., 3.,
        ];
        assert_eq!(run(&mut p), 0);
        assert_eq!(&p[4..], &[0., 0., 2., 3., 0.25, 4., 4., 3., 1., 8., 2., 3.]);
        p[8] = 0.;
        assert_eq!(run(&mut p), -1);
    }
    #[test]
    fn reject_rotation_that_would_reverse_interpolation() {
        let mut p = [
            2., 0., 3., 1., 0., 0., 0., 0., 1., 91., 0., 0., 2., 0., 0., 0.,
        ];
        assert_eq!(run(&mut p), -1);
        assert_eq!(run(&mut p[..15]), -1);
    }
}
