//! Horizontal support on indexed, affine triangle instances. A support
//! polygon spans separated patches, including the space between feet.
mod capacity;
pub mod friction;
pub mod keyframes;
pub mod reaction;
mod shares;
use crate::geometry::V;
use crate::mesh_packet::{integer, meshes, take, transform};
type Point = [f64; 2];

fn cross(a: Point, b: Point, c: Point) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}
fn distance(a: Point, b: Point, p: Point) -> f64 {
    cross(a, b, p) / (a[0] - b[0]).hypot(a[1] - b[1])
}
fn edges(poly: &[Point]) -> impl Iterator<Item = (Point, Point)> + '_ {
    poly.iter()
        .copied()
        .zip(poly.iter().copied().cycle().skip(1))
}
fn hull(mut points: Vec<Point>) -> Vec<Point> {
    // Inputs have already been checked for finiteness. Compare signed zeros as equal.
    points.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap());
    points.dedup();
    if points.len() <= 2 {
        return points;
    }
    let mut result = Vec::new();
    for _ in 0..2 {
        let start = result.len();
        for &p in &points {
            while result.len() >= start + 2
                && cross(result[result.len() - 2], result[result.len() - 1], p) <= 0.
            {
                result.pop();
            }
            result.push(p);
        }
        result.pop();
        points.reverse();
    }
    result
}

fn patch(points: &[V], indices: &[f64], cut: f64, footprint: &mut Vec<Point>) {
    let mut seen = vec![false; points.len()];
    for triangle in indices.chunks_exact(3) {
        for i in 0..3 {
            let index = triangle[i] as usize;
            let a = points[index];
            let b = points[triangle[(i + 1) % 3] as usize];
            if a[2] <= cut && !seen[index] {
                footprint.push([a[0], a[1]]);
                seen[index] = true;
            }
            if (a[2] <= cut) != (b[2] <= cut) {
                let (lo, hi) = if a[2] <= cut { (a, b) } else { (b, a) };
                let t = (cut - lo[2]) / (hi[2] - lo[2]);
                footprint.push(std::array::from_fn(|k| lo[k] + t * (hi[k] - lo[k])));
            }
        }
    }
}

// Keep the first limiting edge in hull order on a tie.
fn load_margin(polygon: &[Point], load: Point) -> [f64; 5] {
    let mut best = [f64::INFINITY, 0., 0., 0., 0.];
    for (a, b) in edges(polygon) {
        let d = distance(a, b, load);
        if d < best[0] {
            best = [d, a[0], a[1], b[0], b[1]];
        }
    }
    best
}

// [load X/Y, three reserved values, ordered XY hull from support_v1].
// Overwrite only the header, leaving the stationary hull for the next pose.
pub fn margin(p: &mut [f64]) -> i32 {
    if !(11..=8197).contains(&p.len()) || p.len() % 2 == 0 || p.iter().any(|v| !v.is_finite()) {
        return -1;
    }
    let (head, vertices) = p.split_at_mut(5);
    let (polygon, _) = vertices.as_chunks::<2>();
    let best = load_margin(polygon, [head[0], head[1]]);
    if !best[0].is_finite() {
        return -1;
    }
    head.copy_from_slice(&best);
    0
}

// Header: plane Z, tolerance, load present, load X/Y, polygon limit, mesh
// and instance counts. Output: vertices, area, signed load margin, limiting
// edge XYXY, per-instance clearances, then the polygon if within the limit.
fn measure(mut input: &[f64]) -> Option<Vec<f64>> {
    let header = take(&mut input, 8)?;
    let (plane, tolerance, load) = (header[0], header[1], [header[3], header[4]]);
    let limit = integer(header[5])?;
    let count = integer(header[7])?;
    if header.iter().any(|x| !x.is_finite())
        || tolerance < 0.
        || count == 0
        || count > 2048
        || limit > 4096
    {
        return None;
    }
    // Flag 3 adds normalized per-instance limits before the mesh records.
    let caps = if matches!(header[2], 3. | 4.) {
        let limits = take(&mut input, count)?;
        if limits.iter().any(|v| !(0.0..=1.0).contains(v)) {
            return None;
        }
        Some(limits)
    } else {
        None
    };
    let meshes = meshes(&mut input, integer(header[6])?)?;
    let mut out = vec![0.; 7 + count];
    // Load flag 2 reserves a status and five values per support before the hull.
    let sharing = header[2] == 2. || caps.is_some();
    let mut patches = Vec::new();
    let mut footprint = Vec::new();
    let mut points = Vec::new();
    let mut corners = 0usize;
    for gap in &mut out[7..] {
        let obj = take(&mut input, 18)?;
        let (xyz, indices) = meshes.get(integer(obj[0])?)?;
        corners = corners.checked_add(indices.len())?;
        if corners > 1_500_000 || indices.is_empty() {
            return None;
        }
        points.clear();
        for p in xyz.chunks_exact(3) {
            let v = transform(&obj[2..], p);
            if v.iter().any(|x| !x.is_finite()) {
                return None;
            }
            points.push(v);
        }
        let bottom = indices
            .iter()
            .map(|&i| points[i as usize][2])
            .fold(f64::INFINITY, f64::min);
        *gap = bottom - plane;
        let start = footprint.len();
        if gap.abs() <= tolerance + 1e-9 {
            patch(
                &points,
                indices,
                bottom.max(plane + tolerance),
                &mut footprint,
            );
        }
        if sharing {
            let patch = &footprint[start..];
            if patch.iter().flatten().any(|v| !v.is_finite()) {
                return None;
            }
            patches.push(hull(patch.to_vec()));
        }
    }
    if footprint.iter().flatten().any(|x| !x.is_finite()) {
        return None;
    }
    let polygon = hull(footprint);
    out[0] = polygon.len() as f64;
    for (a, b) in edges(&polygon) {
        out[1] += cross(polygon[0], a, b);
    }
    out[1] *= 0.5;
    let mut margin = f64::INFINITY;
    if header[2] != 0. && polygon.len() >= 3 {
        let best = load_margin(&polygon, load);
        margin = best[0];
        out[2..7].copy_from_slice(&best);
    }
    if sharing {
        let index = out.len();
        out.resize(index + 1 + 5 * count + usize::from(caps.is_some()), 0.);
        if margin >= 0. && out[1] > 0. {
            if let Some(mut rows) = shares::solve(&patches, &polygon, load) {
                if let Some(limits) = caps {
                    out[index + 1 + 5 * count] =
                        match capacity::fit(&patches, load, limits, &mut rows) {
                            Some(true) => 1.,
                            Some(false) => -1.,
                            None => 0.,
                        };
                }
                out[index] = 1.;
                for (dest, value) in out[index + 1..].iter_mut().zip(rows.into_iter().flatten()) {
                    *dest = value;
                }
            } else {
                out[index] = -1.;
            }
        }
    }
    // Flag 4 appends local contact hulls for the joint friction check.
    if header[2] == 4. && out[7 + count] == 1. {
        for patch in patches {
            out.push(patch.len() as f64);
            out.extend(patch.into_iter().flatten());
        }
    }
    if polygon.len() <= limit {
        out.extend(polygon.into_iter().flatten());
    }
    out.iter().all(|v| v.is_finite()).then_some(out)
}
pub fn run(p: &mut [f64]) -> i32 {
    let Some(out) = measure(p) else {
        return -1;
    };
    if out.len() > p.len() {
        return -1;
    }
    p[..out.len()].copy_from_slice(&out);
    0
}

// Intersect inward-shifted half planes, then project the fixed load onto
// the feasible region. Translating the supports by the opposite displacement
// preserves their spacing and minimizes horizontal travel.
pub fn balance(p: &mut [f64]) -> i32 {
    if !(9..=515).contains(&p.len())
        || p.len() % 2 == 0
        || p[2] < 0.
        || p.iter().any(|x| !x.is_finite())
    {
        return -1;
    }
    let load = [p[0], p[1]];
    let polygon: Vec<Point> = p[3..].chunks_exact(2).map(|v| [v[0], v[1]]).collect();
    let mut inset = polygon.clone();
    if !clip(&mut inset, &polygon, p[2]) {
        return -2;
    }
    let delta = displacement(&inset, load);
    p[..2].copy_from_slice(&delta);
    if delta.iter().all(|x| x.is_finite()) {
        0
    } else {
        -1
    }
}

fn clip(inset: &mut Vec<Point>, polygon: &[Point], margin: f64) -> bool {
    for (a, b) in edges(polygon) {
        let mut clipped = Vec::new();
        for (x, y) in edges(inset) {
            let u = distance(a, b, x) - margin;
            let v = distance(a, b, y) - margin;
            if u >= 0. {
                clipped.push(x);
            }
            if (u >= 0.) != (v >= 0.) {
                let t = u / (u - v);
                clipped.push(std::array::from_fn(|k| x[k] + t * (y[k] - x[k])));
            }
        }
        if clipped.is_empty() {
            return false;
        }
        *inset = clipped;
    }

    true
}

// Vector from the closest boundary point to the query.
fn displacement(inset: &[Point], load: Point) -> Point {
    let mut result = [f64::NAN; 2];
    let mut best = f64::INFINITY;
    for (a, b) in edges(inset) {
        let (x, y) = (load[0] - a[0], load[1] - a[1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let den = dx * dx + dy * dy;
        let t = if den > 0. {
            ((x * dx + y * dy) / den).clamp(0., 1.)
        } else {
            0.
        };
        let delta = [x - t * dx, y - t * dy];
        let d = delta[0].hypot(delta[1]);
        if d < best {
            best = d;
            result = delta;
        }
    }

    result
}

// Each CCW footprint translated by minus the projected load is a region of
// feasible root offsets. Intersect all samples before projecting zero once.
// [margin, outX, outY, (vertexCount, loadX, loadY, xy...)*]
pub fn motion(p: &mut [f64]) -> i32 {
    if !(12..=3 + 600 * 515).contains(&p.len()) || p[0] < 0. || !p.iter().all(|v| v.is_finite()) {
        return -1;
    }
    let mut region = vec![];
    let mut rest = &p[3..];
    let mut inside = true;
    let mut count = 0;
    while !rest.is_empty() {
        count += 1;
        let n = rest[0] as usize;
        if count > 600 || !(3..=256).contains(&n) || n as f64 != rest[0] || rest.len() < 3 + 2 * n {
            return -1;
        }
        let poly: Vec<Point> = rest[3..3 + 2 * n]
            .chunks_exact(2)
            .map(|xy| [xy[0] - rest[1], xy[1] - rest[2]])
            .collect();
        if edges(&poly).any(|(a, b)| !distance(a, b, [0.; 2]).is_finite()) {
            return -1;
        }
        inside &= edges(&poly).all(|(a, b)| distance(a, b, [0.; 2]) >= p[0]);
        if region.is_empty() {
            region = poly.clone();
        }
        if !clip(&mut region, &poly, p[0]) {
            return -2;
        }
        rest = &rest[3 + 2 * n..];
    }
    let [x, y] = if inside {
        [0.; 2]
    } else {
        displacement(&region, [0.; 2])
    };
    if !x.is_finite() || !y.is_finite() {
        return -1;
    }
    p[1] = -x;
    p[2] = -y;
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn intersect_motion_constraints() {
        let mut p = vec![1., 0., 0.];
        for load in [[6., 0.], [0., -5.]] {
            p.push(4.);
            p.extend(load);
            p.extend([-4., -4., 4., -4., 4., 4., -4., 4.]);
        }
        assert_eq!(motion(&mut p), 0);
        assert_eq!(p[1..3], [-3., 2.]);
        p[15] = -6.;
        assert_eq!(motion(&mut p), -2);
        p.pop();
        assert_eq!(motion(&mut p), -1);
    }
    #[test]
    fn stationary_hull_updates_distance_and_limiting_edge() {
        let mut p = [0., 0., 0., 0., 0., -1., -1., 1., -1., 1., 1., -1., 1.];
        let original = p;
        assert_eq!(margin(&mut p), 0);
        assert_eq!(p[..5], [1., -1., -1., 1., -1.]);
        p[..2].copy_from_slice(&[2., 0.]);
        assert_eq!(margin(&mut p), 0);
        assert_eq!(p[..5], [-1., 1., -1., 1., 1.]);
        assert_eq!(p[5..], original[5..]);
        assert_eq!(margin(&mut p[..12]), -1);
        assert_eq!(margin(&mut p[..9]), -1);
        p[5] = f64::NAN;
        assert_eq!(margin(&mut p), -1);
    }

    #[test]
    fn repeated_and_collinear_points() {
        assert_eq!(
            hull(vec![[1., 2.], [1., 2.], [2., 4.], [0., -0.], [0., 0.]]),
            vec![[0., 0.], [2., 4.]]
        );
        assert_eq!(edges(&[]).count(), 0);
    }
    #[test]
    fn margin_can_collapse_to_one_point() {
        let mut p = [4., -3., 1., -1., -1., 1., -1., 1., 1., -1., 1.];
        assert_eq!(balance(&mut p), 0);
        assert_eq!(p[..2], [4., -3.]);
        p[2] = 1.001;
        assert_eq!(balance(&mut p), -2);
    }
    #[test]
    fn malformed_packets_fail_closed() {
        assert_eq!(run(&mut []), -1);
        assert_eq!(run(&mut [0.; 8]), -1);
        assert_eq!(balance(&mut [0.; 8]), -1);
    }
}
