//! Joint vertical force limits. The set of attainable projected loads is
//! convex. Its extreme point along an axis is a continuous knapsack problem:
//! fill each patch at its furthest vertex in descending projection order.
use super::{displacement, hull, shares::weights, Point};

struct Extreme {
    point: Point,
    contributions: Vec<(usize, f64, Point)>,
}

fn extreme(patches: &[Vec<Point>], caps: &[f64], p: Point, n: Point) -> Option<Extreme> {
    let dot = |q: Point| (q[0] - p[0]) * n[0] + (q[1] - p[1]) * n[1];
    let mut ranked = Vec::new();
    for (i, patch) in patches.iter().enumerate() {
        if patch.is_empty() || caps[i] == 0. {
            continue;
        }
        let q = *patch.iter().max_by(|a, b| dot(**a).total_cmp(&dot(**b)))?;
        let score = dot(q);
        if !score.is_finite() {
            return None;
        }
        ranked.push((i, q, score));
    }
    let mut selected = Extreme {
        point: [0.; 2],
        contributions: allocate(ranked, caps)?,
    };
    for &(_, f, q) in &selected.contributions {
        for k in 0..2 {
            selected.point[k] += f * q[k];
        }
    }
    selected
        .point
        .iter()
        .all(|v| v.is_finite())
        .then_some(selected)
}

pub(super) fn allocate<T>(
    mut ranked: Vec<(usize, T, f64)>,
    caps: &[f64],
) -> Option<Vec<(usize, f64, T)>> {
    ranked.sort_by(|a, b| b.2.total_cmp(&a.2));
    let mut result = Vec::new();
    let mut left = 1f64;
    for (i, q, _) in ranked {
        let f = caps[i].min(left);
        result.push((i, f, q));
        left -= f;
        if left <= 0. {
            break;
        }
    }
    (left <= 1e-12).then_some(result)
}

fn coordinates(poly: &[Point], p: Point) -> Option<Vec<f64>> {
    match poly {
        [] => None,
        [_] => Some(vec![1.]),
        [a, b] => {
            let k = usize::from((b[1] - a[1]).abs() > (b[0] - a[0]).abs());
            let u = ((p[k] - a[k]) / (b[k] - a[k])).clamp(0., 1.);
            Some(vec![1. - u, u])
        }
        _ => weights(poly, p),
    }
}

// Reconstruct a physically admissible point on each patch. Verify both
// moment equations, total normal load and every cap before exposing a split.
fn reconstruct(
    pool: &[Extreme],
    poly: &[Point],
    p: Point,
    caps: &[f64],
    rows: &mut [[f64; 5]],
) -> Option<()> {
    let mut sums = vec![[0.; 3]; rows.len()];
    for (&q, w) in poly.iter().zip(coordinates(poly, p)?) {
        let e = pool.iter().find(|e| e.point == q)?;
        for &(i, f, v) in &e.contributions {
            sums[i][0] += f * w;
            sums[i][1] += f * w * v[0];
            sums[i][2] += f * w * v[1];
        }
    }
    let mut residual = [-1., -p[0], -p[1]];
    for (i, &[f, _, _]) in sums.iter().enumerate() {
        if f > caps[i] + 1e-12 || f < rows[i][0] - 1e-9 || f > rows[i][1] + 1e-9 {
            return None;
        }
        for k in 0..3 {
            residual[k] += sums[i][k];
        }
    }
    if residual.iter().any(|r| !r.is_finite() || r.abs() > 1e-8) {
        return None;
    }
    for (row, [f, x, y]) in rows.iter_mut().zip(sums) {
        row[2] = f;
        row[3] = if f > 0. { x / f } else { 0. };
        row[4] = if f > 0. { y / f } else { 0. };
    }
    Some(())
}

// A separating direction proves overload. Numerical stalls are unresolved.
pub(super) fn fit(
    patches: &[Vec<Point>],
    p: Point,
    caps: &[f64],
    rows: &mut [[f64; 5]],
) -> Option<bool> {
    if patches
        .iter()
        .zip(caps)
        .filter(|(patch, _)| !patch.is_empty())
        .map(|(_, c)| *c)
        .sum::<f64>()
        < 1. - 1e-12
    {
        return Some(false);
    }
    if rows.iter().zip(caps).all(|(r, c)| r[2] <= *c + 1e-12) {
        return Some(true);
    }
    let mut pool = Vec::<Extreme>::new();
    let mut n = [1., 0.];
    for _ in 0..128 {
        let e = extreme(patches, caps, p, n)?;
        let score = (e.point[0] - p[0]) * n[0] + (e.point[1] - p[1]) * n[1];
        if score < -1e-9 {
            return Some(false);
        }
        if pool.iter().any(|a| a.point == e.point) {
            return None;
        }
        pool.push(e);
        let poly = hull(pool.iter().map(|a| a.point).collect());
        if reconstruct(&pool, &poly, p, caps, rows).is_some() {
            return Some(true);
        }
        let d = displacement(&poly, p);
        let len = d[0].hypot(d[1]);
        if !len.is_finite() || len <= 1e-10 {
            return None;
        }
        n = [d[0] / len, d[1] / len];
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    fn solve(points: &[Point], caps: &[f64]) -> (Option<bool>, Vec<[f64; 5]>) {
        let patches: Vec<_> = points.iter().map(|&p| vec![p]).collect();
        let mut rows =
            super::super::shares::solve(&patches, &hull(points.to_vec()), [0., 0.]).unwrap();
        (fit(&patches, [0., 0.], caps, &mut rows), rows)
    }
    #[test]
    fn joint_overload_even_when_each_pad_can_be_unloaded() {
        let p = [[-1., -1.], [1., -1.], [1., 1.], [-1., 1.]];
        let (ok, r) = solve(&p, &[0.2, 0.2, 1., 1.]);
        assert!(r.iter().all(|v| v[0] == 0.));
        assert_eq!(ok, Some(false));
        let (ok, r) = solve(&p, &[0.1, 0.4, 0.1, 0.4]);
        assert_eq!(ok, Some(true));
        assert!((r[1][2] - 0.4).abs() < 1e-10);
    }
    #[test]
    fn square_limits_agree_with_diagonal_force_equations() {
        // A centered load requires equal forces at opposite corners.
        let p = [[-3., -2.], [3., -2.], [3., 2.], [-3., 2.]];
        for k in 0..1296usize {
            let caps: [f64; 4] =
                std::array::from_fn(|i| ((k / 6usize.pow(i as u32)) % 6) as f64 / 10.);
            let expected = caps[0].min(caps[2]) + caps[1].min(caps[3]) >= 0.5;
            let (ok, rows) = solve(&p, &caps);
            assert_eq!(ok, Some(expected), "{caps:?}");
            if expected {
                assert!((rows[0][2] - rows[2][2]).abs() < 1e-9);
                assert!((rows[1][2] - rows[3][2]).abs() < 1e-9);
                for i in 0..4 {
                    assert!(rows[i][2] <= caps[i] + 1e-12);
                }
            }
        }
    }

    #[test]
    fn interior_support_can_take_entire_load() {
        let p = [[-1., -1.], [1., -1.], [0., 1.], [0., 0.]];
        let (ok, r) = solve(&p, &[0., 0., 0., 1.]);
        assert_eq!(ok, Some(true));
        assert_eq!(r[3][2], 1.);
        assert_eq!(solve(&p, &[0., 0., 0., 0.99]).0, Some(false));
    }
}
