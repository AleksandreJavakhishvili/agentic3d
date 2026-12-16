//! Normal reactions on a horizontal plane. Each patch can support a resultant
//! anywhere in its convex hull. The limits for different feet are marginal.
use super::{cross, edges, hull, Point};

// At share s, attainable loads form s A + (1-s) B. Its edge normals
// come from A or B. Intersect the corresponding scalar constraints on s.
// Coordinate axes also bound points and collinear segments.
fn interval(a: &[Point], b: &[Point], p: Point) -> Option<(f64, f64)> {
    if a.is_empty() {
        return Some((0., 0.));
    }
    if b.is_empty() {
        return Some((1., 1.));
    }
    let mut lo = 0f64;
    let mut hi = 1f64;
    let axes = edges(a)
        .chain(edges(b))
        .map(|(u, v)| [v[1] - u[1], u[0] - v[0]]);
    for n in axes.chain([[1., 0.], [-1., 0.], [0., 1.], [0., -1.]]) {
        let projection = |poly: &[Point]| {
            poly.iter()
                .map(|q| (q[0] - p[0]) * n[0] + (q[1] - p[1]) * n[1])
                .fold(f64::NEG_INFINITY, f64::max)
        };
        let (x, y) = (projection(a), projection(b));
        if !x.is_finite() || !y.is_finite() {
            return None;
        }
        // Require s*x + (1-s)*y >= 0.
        if x < 0. && y < 0. {
            if x.max(y) < -1e-9 * n[0].hypot(n[1]) {
                return None;
            }
        } else if x < 0. {
            hi = hi.min(y / (y - x));
        } else if y < 0. {
            lo = lo.max(-y / (x - y));
        }
    }
    (lo <= hi + 1e-9).then_some((lo.min(hi), hi))
}

// A simultaneous witness, obtained by triangulating about the mean of the
// outer vertices. Share coincident vertices equally between their owners.
pub(super) fn weights(poly: &[Point], p: Point) -> Option<Vec<f64>> {
    let count = poly.len() as f64;
    let center = std::array::from_fn(|k| poly.iter().map(|v| v[k]).sum::<f64>() / count);
    for (i, (a, b)) in edges(poly).enumerate() {
        let area = cross(center, a, b);
        if area <= 0. {
            continue;
        }
        let u = cross(center, p, b) / area;
        let v = cross(center, a, p) / area;
        let w = cross(a, b, p) / area;
        if u.min(v).min(w) < -1e-10 {
            continue;
        }
        let mut result = vec![w.max(0.) / count; poly.len()];
        result[i] += u.max(0.);
        result[(i + 1) % poly.len()] += v.max(0.);
        let sum = result.iter().sum::<f64>();
        if !sum.is_finite() || sum <= 0. {
            return None;
        }
        for x in &mut result {
            *x /= sum;
        }
        return Some(result);
    }
    None
}

// Per patch: minimum, maximum, example share, center of pressure X and Y.
pub(super) fn solve(patches: &[Vec<Point>], poly: &[Point], p: Point) -> Option<Vec<[f64; 5]>> {
    let size = patches.iter().map(Vec::len).sum::<usize>();
    if size > 512 || size * size * patches.len() > 4_000_000 || poly.len() < 3 {
        return None;
    }
    let mut result = vec![[0.; 5]; patches.len()];
    for (&point, w) in poly.iter().zip(weights(poly, p)?) {
        let owners: Vec<_> = patches
            .iter()
            .enumerate()
            .filter(|(_, patch)| patch.contains(&point))
            .map(|(i, _)| i)
            .collect();
        if owners.is_empty() {
            return None;
        }
        let fraction = w / owners.len() as f64;
        for i in owners {
            result[i][2] += fraction;
            result[i][3] += fraction * point[0];
            result[i][4] += fraction * point[1];
        }
    }
    let mut residual = [-1., -p[0], -p[1]];
    for (i, row) in result.iter_mut().enumerate() {
        if patches[i].is_empty() {
            continue;
        }
        let rest = hull(
            patches
                .iter()
                .enumerate()
                .filter(|(j, _)| i != *j)
                .flat_map(|(_, a)| a.iter().copied())
                .collect(),
        );
        let (lo, hi) = interval(&patches[i], &rest, p)?;
        if row[2] < lo - 1e-9 || row[2] > hi + 1e-9 {
            return None;
        }
        row[0] = lo;
        row[1] = hi;
        for k in 0..3 {
            residual[k] += row[k + 2];
        }
        if row[2] > 0. {
            row[3] /= row[2];
            row[4] /= row[2];
        }
    }
    if residual.iter().any(|r| !r.is_finite() || r.abs() > 1e-8) {
        return None;
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rect(x: f64) -> Vec<Point> {
        vec![[x - 2., -1.], [x + 2., -1.], [x + 2., 1.], [x - 2., 1.]]
    }
    fn check(patches: &[Vec<Point>], p: Point) -> Vec<[f64; 5]> {
        let all = hull(patches.iter().flatten().copied().collect());
        solve(patches, &all, p).unwrap()
    }
    #[test]
    fn triangles_have_unique_reactions() {
        let r = check(&[vec![[0., 0.]], vec![[4., 0.]], vec![[0., 4.]]], [1., 2.]);
        for (row, w) in r.iter().zip([0.25, 0.25, 0.5]) {
            for &v in &row[..3] {
                assert!((v - w).abs() < 1e-12);
            }
        }
    }
    #[test]
    fn broad_pads_bound_normal_reactions() {
        let r = check(&[rect(-10.), rect(10.)], [0., 0.]);
        for row in r {
            assert_eq!(row[..3], [0.4, 0.6, 0.5]);
        }
        let r = check(&[rect(-10.), rect(10.)], [12., 1.]);
        assert_eq!(r[0][..3], [0.; 3]);
        assert_eq!(r[1][..3], [1.; 3]);
    }
    #[test]
    fn coincident_and_lifted_pads() {
        let r = check(&[rect(0.), rect(0.), vec![]], [0., 0.]);
        assert_eq!(r[0][..3], [0., 1., 0.5]);
        assert_eq!(r[2], [0.; 5]);
        assert_eq!(check(&[rect(0.), vec![]], [1., 0.])[0][..3], [1.; 3]);
    }
}
