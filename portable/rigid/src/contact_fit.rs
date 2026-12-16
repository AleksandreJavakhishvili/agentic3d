//! Recover a rigid end pose from corresponding bind vertices and world anchors.
//! The two widest independent directions determine orientation. Centroids
//! determine translation. Verify all correspondences, including unused ones.
use crate::geometry::{add, cross, length, normalized, rotate, scale, sub, vec3, xyz_rotation, V};

fn basis(a: V, b: V) -> Option<[V; 3]> {
    let x = normalized(a);
    let n = cross(x, b);
    if length(n) <= 1e-9 * length(a).max(length(b)) {
        return None;
    }
    let z = normalized(n);
    Some([x, cross(z, x), z])
}

fn solve(points: &[(V, V)]) -> Option<[f64; 7]> {
    let (first, anchor) = points[0];
    let diffs = || points.iter().map(|&(a, b)| (sub(a, first), sub(b, anchor)));
    let (a, u) = diffs().max_by_key(|p| length(p.0).to_bits())?;
    let (b, v) = diffs().max_by_key(|p| length(cross(a, p.0)).to_bits())?;
    let local = basis(a, b)?;
    let world = basis(u, v)?;
    // R = world * local^T. Convert to the XYZ convention used by skin.
    let r: [[f64; 3]; 3] = std::array::from_fn(|i| {
        std::array::from_fn(|j| (0..3).map(|k| world[k][i] * local[k][j]).sum())
    });
    let cy = libm::hypot(r[0][0], r[0][1]);
    let y = libm::atan2(r[0][2], cy);
    let (x, z) = if cy > 1e-12 {
        (
            libm::atan2(-r[1][2], r[2][2]),
            libm::atan2(-r[0][1], r[0][0]),
        )
    } else {
        (libm::atan2(r[2][1], r[1][1]), 0.)
    };
    let degrees = [x, y, z].map(f64::to_degrees);
    let q = xyz_rotation(degrees);
    let delta = |&(p, t): &(V, V)| sub(t, rotate(q, p));
    let target = scale(
        points
            .iter()
            .map(delta)
            .fold([0.; 3], |sum, d| add(sum, d, 1.)),
        1. / points.len() as f64,
    );
    let error = points
        .iter()
        .map(delta)
        .map(|d| length(sub(d, target)))
        .fold(0f64, f64::max);
    let result = [
        target[0], target[1], target[2], degrees[0], degrees[1], degrees[2], error,
    ];
    result.iter().all(|v| v.is_finite()).then_some(result)
}

// Input: dimensions, bind tip (mm), then normalized xyz and world xyz per pin.
// Output: world target, XYZ degrees, maximum rigid-fit error (mm).
pub fn run(p: &mut [f64]) -> i32 {
    if !(24..=1542).contains(&p.len())
        || p.len() % 6 != 0
        || !p.iter().all(|x| x.is_finite())
        || p[..3].iter().any(|&x| x <= 0.)
    {
        return -1;
    }
    let points: Vec<_> = p[6..]
        .chunks_exact(6)
        .map(|row| {
            (
                std::array::from_fn(|i| row[i] * p[i] - p[3 + i]),
                vec3(&row[3..]),
            )
        })
        .collect();
    let Some(output) = solve(&points) else {
        return -2;
    };
    p[..7].copy_from_slice(&output);
    0
}

// Two world targets, release time, landing time and lift in mm.
// Emit [seconds, x, y, z] samples for portable linear target tracks.
// Both the quintic reach and the symmetric lift have zero velocity and
// acceleration at release and touchdown before piecewise linear sampling.
pub fn swing(p: &mut [f64]) -> i32 {
    if p.len() < 12 || p.len() % 8 != 4 || p.len() > 1028 || !p[..9].iter().all(|n| n.is_finite()) {
        return -1;
    }
    let (a, b) = (vec3(p), vec3(&p[3..]));
    let (start, end, lift) = (p[6], p[7], p[8]);
    if start < 0. || end <= start || lift <= 0. {
        return -1;
    }
    let n = p.len() / 4 - 1;
    for (i, row) in p.chunks_exact_mut(4).enumerate() {
        let u = i as f64 / n as f64;
        let reach = u * u * u * (10. + u * (6. * u - 15.));
        let h = 4. * u * (1. - u);
        let mut point = crate::geometry::lerp(a, b, reach);
        point[2] += lift * h * h * h;
        row[0] = if i == n {
            end
        } else {
            start + (end - start) * u
        };
        row[1..].copy_from_slice(if i == n { &b } else { &point });
    }
    if p.iter().all(|x| x.is_finite()) {
        0
    } else {
        -1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn swing_reaches_apex_and_keeps_endpoints() {
        let mut p = [0.; 68];
        p[..9].copy_from_slice(&[1., 2., 3., 5., -4., 7., 0.25, 0.75, 10.]);
        assert_eq!(swing(&mut p), 0);
        assert_eq!(&p[..4], &[0.25, 1., 2., 3.]);
        assert_eq!(&p[32..36], &[0.5, 3., -1., 15.]);
        assert_eq!(&p[64..], &[0.75, 5., -4., 7.]);
        assert!(p.chunks_exact(4).all(|row| row[3] >= 3.));
        assert_eq!(swing(&mut [0.; 68]), -1);
    }
    #[test]
    fn recovers_oblique_and_singular_poses() {
        for degrees in [
            [11., 24., 153.],
            [44., 90., 17.],
            [11., -90., 80.],
            [0., 180., 0.],
        ] {
            let mut p = vec![2., 3., 4., 1., -1., 2.];
            for xyz in [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [0., 0., 1.]] {
                p.extend(xyz);
                let v = std::array::from_fn(|i| xyz[i] * p[i] - p[i + 3]);
                p.extend(add([7., 8., 9.], rotate(xyz_rotation(degrees), v), 1.));
            }
            assert_eq!(run(&mut p), 0);
            assert!(length(sub(vec3(&p), [7., 8., 9.])) < 1e-10 && p[6] < 1e-10);
        }
    }
    #[test]
    fn rejects_ambiguous_correspondences() {
        let mut p = [1.; 24];
        assert_eq!(run(&mut p), -2);
        assert_eq!(run(&mut p[..23]), -1);
    }
}
