use super::Point;

type Ring = (Vec<Point>, Vec<Point>);

pub(super) fn rings(
    polygon: &[Point],
    holes: &[Vec<Point>],
    bevel: f64,
    depth: f64,
) -> Result<Vec<Ring>, String> {
    if !(0.001..=10000.0).contains(&depth) || !(0.0..=5000.0).contains(&bevel) {
        return Err("Extrusion depth or bevel out of range".into());
    }
    if 2.0 * bevel >= depth {
        return Err("Bevel must be below half the depth".into());
    }
    if holes.len() > 32 {
        return Err("Extrusion exceeds 32 holes".into());
    }
    let loops = std::iter::once(polygon).chain(holes.iter().map(Vec::as_slice));
    if loops.clone().map(<[Point]>::len).sum::<usize>() > 1024 {
        return Err("Extrusion exceeds 1024 vertices per layer".into());
    }

    let mut result = Vec::with_capacity(1 + holes.len());
    for (i, points) in loops.enumerate() {
        if !(3..=128).contains(&points.len()) {
            return Err("Expected 3 to 128 vertices per extrusion contour".into());
        }
        if points
            .iter()
            .flatten()
            .any(|v| !(-10000.0..=10000.0).contains(v))
        {
            return Err("Extrusion coordinate out of range".into());
        }
        // Offset in CCW order, then reverse both hole layers to keep vertices paired.
        let mut wall = outline(points.to_vec())?;
        let mut cap = rim(&wall, if i == 0 { bevel } else { -bevel })?;
        if i != 0 {
            wall.reverse();
            cap.reverse();
        }
        result.push((wall, cap));
    }
    check_layer(&result, |ring| &ring.0)?;
    if bevel != 0.0 {
        check_layer(&result, |ring| &ring.1)?;
    }
    Ok(result)
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn cross(a: Point, b: Point) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn edges(p: &[Point]) -> impl Iterator<Item = (Point, Point)> + '_ {
    p.iter().copied().zip(p.iter().copied().cycle().skip(1))
}

fn area(p: &[Point]) -> f64 {
    let mut prev = p[p.len() - 1];
    let mut sum = 0.0;
    for &point in p {
        sum += cross(prev, point);
        prev = point;
    }
    sum * 0.5
}

fn intersects(a: Point, b: Point, c: Point, d: Point) -> bool {
    let ab = sub(b, a);
    let cd = sub(d, c);
    (0..2).all(|i| a[i].max(b[i]) >= c[i].min(d[i]) && c[i].max(d[i]) >= a[i].min(b[i]))
        && cross(ab, sub(c, a)) * cross(ab, sub(d, a)) <= 0.0
        && cross(cd, sub(a, c)) * cross(cd, sub(b, c)) <= 0.0
}

pub(in crate::scene) fn outline(mut p: Vec<Point>) -> Result<Vec<Point>, String> {
    let signed_area = area(&p);
    if signed_area.abs() <= 1e-10 {
        return Err("Expected a nonzero outline".into());
    }
    let n = p.len();
    for (i, (a, b)) in edges(&p).enumerate() {
        let ab = sub(b, a);
        let c = p[(i + 2) % n];
        if dot(ab, ab).sqrt() < 0.0001 || dot(sub(c, b), sub(c, b)).sqrt() < 0.0001 {
            return Err(format!(
                "Remove repeated or near-duplicate outline vertices near {b:?}"
            ));
        }
        if cross(ab, sub(c, b)).abs() <= 1e-10 {
            return Err(format!(
                "Remove collinear middle vertex {b:?} between {a:?} and {c:?}"
            ));
        }
        for j in i + 2..n {
            if i == 0 && j == n - 1 {
                continue;
            }
            if intersects(a, b, p[j], p[(j + 1) % n]) {
                return Err(format!(
                    "Outline intersects itself at edges {a:?}–{b:?} and {:?}–{:?}",
                    p[j],
                    p[(j + 1) % n]
                ));
            }
        }
    }
    if signed_area < 0.0 {
        p.reverse();
    }
    Ok(p)
}

fn rim(p: &[Point], bevel: f64) -> Result<Vec<Point>, String> {
    if bevel == 0.0 {
        return Ok(p.to_vec());
    }
    let n = p.len();
    let directions: Vec<_> = edges(p)
        .map(|(a, b)| {
            let v = sub(b, a);
            let scale = 1.0 / dot(v, v).sqrt();
            [v[0] * scale, v[1] * scale]
        })
        .collect();

    // Intersect the two parallel offsets at each corner.
    let mut cap = Vec::with_capacity(n);
    for (i, &[x, y]) in p.iter().enumerate() {
        let prev = directions[(i + n - 1) % n];
        let next = directions[i];
        let scale = bevel / (1.0 + dot(prev, next));
        cap.push([
            x - (prev[1] + next[1]) * scale,
            y + (prev[0] + next[0]) * scale,
        ]);
    }
    for i in 0..n {
        let length = dot(sub(cap[(i + 1) % n], cap[i]), directions[i]);
        if !length.is_finite() || length <= 0.0001 {
            return Err("Bevel collapses an edge".into());
        }
        for j in 0..n {
            let k = (j + 1) % n;
            if i == j || i == k {
                continue;
            }
            if intersects(p[i], cap[i], p[j], p[k])
                || intersects(p[i], cap[i], cap[j], cap[k])
                || intersects(p[i], cap[i], p[j], cap[j])
            {
                return Err("Bevel overlaps the outline".into());
            }
        }
    }
    if area(&cap) <= 0.0 {
        return Err("Bevel collapses polygon".into());
    }
    outline(cap)
}

fn contains(p: &[Point], [x, y]: Point) -> bool {
    let mut inside = false;
    for ([ax, ay], [bx, by]) in edges(p) {
        if (ay > y) != (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay) {
            inside = !inside;
        }
    }
    inside
}

fn check_layer(rings: &[Ring], layer: fn(&Ring) -> &[Point]) -> Result<(), String> {
    for (i, ring) in rings.iter().enumerate() {
        let a = layer(ring);
        for (j, other) in rings[..i].iter().enumerate() {
            let b = layer(other);
            if contains(b, a[0]) != (j == 0) || contains(a, b[0]) {
                return Err("Holes must stay inside the outline and cannot nest".into());
            }
            for (start, end) in edges(a) {
                if edges(b).any(|(c, d)| intersects(start, end, c, d)) {
                    return Err("Extrusion contours touch or intersect".into());
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(x: f64, y: f64, s: f64) -> Vec<Point> {
        vec![[x, y], [x + s, y], [x + s, y + s], [x, y + s]]
    }

    #[test]
    fn inset_outer_and_expand_hole_with_paired_vertices() {
        let outer = square(0., 0., 10.);
        let hole = square(4., 4., 2.);
        let reversed = |mut p: Vec<Point>| {
            p.reverse();
            p
        };
        let result = rings(
            &reversed(outer.clone()),
            std::slice::from_ref(&hole),
            1.,
            3.,
        )
        .unwrap();
        assert_eq!(
            result,
            vec![
                (outer, square(1., 1., 8.)),
                (reversed(hole), reversed(square(3., 3., 4.)))
            ]
        );
    }

    #[test]
    fn diagonal_miter() {
        let triangle = [[0., 0.], [4., 0.], [0., 3.]];
        let result = rings(&triangle, &[], 0.5, 2.).unwrap();
        for (actual, expected) in result[0].1.iter().zip([[0.5, 0.5], [2.5, 0.5], [0.5, 2.]]) {
            let delta = sub(*actual, expected);
            assert!(dot(delta, delta) < 1e-24);
        }
    }

    #[test]
    fn concave_outline_excludes_cutout() {
        let outer = [[0., 0.], [8., 0.], [8., 3.], [3., 3.], [3., 8.], [0., 8.]];
        let mut hole = square(1., 4., 1.);
        hole.reverse();
        let result = rings(&outer, std::slice::from_ref(&hole), 0., 1.).unwrap();
        assert_eq!(result[1], (hole.clone(), hole));
        assert!(rings(&outer, &[square(4., 4., 1.)], 0., 1.).is_err());
        assert!(rings(&outer, &[square(2., 2., 2.)], 0., 1.).is_err());
    }

    #[test]
    fn invalid_outlines() {
        for p in [
            vec![[0., 0.], [1., 0.], [2., 0.]],
            vec![[0., 0.], [1., 0.], [1., 1.], [0., 0.]],
            vec![[0., 0.], [1., 0.], [2., 0.], [0., 1.]],
            vec![[0., 0.], [0.00009, 0.], [0., 1.]],
            vec![[0., 0.], [3., 3.], [0., 3.], [2., 0.]],
        ] {
            assert!(rings(&p, &[], 0., 1.).is_err(), "{p:?}");
        }
        assert!(rings(&square(0., 0., 0.0001), &[], 0., 1.).is_ok());
    }

    #[test]
    fn holes_cannot_touch_cross_or_nest() {
        let outer = square(0., 0., 10.);
        let a = square(2., 2., 4.);
        for b in [square(6., 3., 1.), square(5., 5., 2.), square(3., 3., 1.)] {
            assert!(rings(&outer, &[a.clone(), b.clone()], 0., 1.).is_err());
            assert!(rings(&outer, &[b, a.clone()], 0., 1.).is_err());
        }
    }

    #[test]
    fn collapsed_edges_and_cap_only_collisions() {
        assert_eq!(
            rings(&square(0., 0., 2.), &[], 1., 3.).unwrap_err(),
            "Bevel collapses an edge"
        );
        let outer = square(0., 0., 12.);
        for holes in [
            vec![square(2., 4., 2.)],
            vec![square(3., 4., 2.), square(7., 4., 2.)],
        ] {
            assert!(rings(&outer, &holes, 0.99, 3.).is_ok());
            assert!(rings(&outer, &holes, 1., 3.).is_err());
        }
    }

    #[test]
    fn dimension_and_coordinate_limits() {
        let outer = square(-10000., -10000., 20000.);
        for (bevel, depth) in [
            (0., 0.0009),
            (0., 10001.),
            (-1., 3.),
            (1., 2.),
            (f64::NAN, 1.),
            (0., f64::INFINITY),
        ] {
            assert!(rings(&outer, &[], bevel, depth).is_err());
        }
        assert!(rings(&outer, &[], 0., 0.001).is_ok());
        assert!(rings(&outer, &[], 4999., 10000.).is_ok());
        for x in [-10001., 10000., f64::NAN] {
            assert!(rings(&square(x, 0., 1.), &[], 0., 1.).is_err());
        }
    }

    #[test]
    fn contour_and_layer_limits() {
        let outer = square(0., 0., 100.);
        let holes: Vec<_> = (1..=33).map(|i| square(2. * i as f64, 2., 1.)).collect();
        assert!(rings(&outer, &holes[..32], 0., 1.).is_ok());
        assert!(rings(&outer, &holes, 0., 1.).is_err());
        assert!(rings(&outer[..2], &[], 0., 1.).is_err());

        let circle = |x: f64, radius: f64, n: usize| -> Vec<Point> {
            (0..n)
                .map(|i| {
                    let angle = std::f64::consts::TAU * i as f64 / n as f64;
                    [x + radius * angle.cos(), radius * angle.sin()]
                })
                .collect()
        };
        let outer = circle(0., 30., 128);
        let mut holes: Vec<_> = (1..=7).map(|i| circle(3. * i as f64, 1., 128)).collect();
        assert!(rings(&outer, &holes, 0., 1.).is_ok());
        holes.push(circle(-3., 1., 3));
        assert_eq!(
            rings(&outer, &holes, 0., 1.).unwrap_err(),
            "Extrusion exceeds 1024 vertices per layer"
        );
        assert!(rings(&outer, &[circle(0., 1., 129)], 0., 1.).is_err());
    }
}
