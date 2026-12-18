//! Pairwise surface contact for triangles in world-space millimetres.

#[derive(PartialEq, Eq, Debug, Clone, Copy, Ord, PartialOrd)]
pub enum Contact {
    Separate,
    /// A point or segment confined to the boundary of at least one triangle.
    Touch,
    /// The triangles share positive area in a common plane.
    Coplanar,
    /// A transverse intersection through both triangle interiors.
    Crossing,
}

type Point = [f64; 3];
type Triangle = [Point; 3];

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Point, b: Point) -> Point {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn length(v: Point) -> f64 {
    dot(v, v).sqrt()
}

fn edges([a, b, c]: Triangle) -> [Point; 3] {
    [sub(b, a), sub(c, b), sub(a, c)]
}

fn normal(edges: [Point; 3], tol: f64) -> Option<Point> {
    let n = cross(edges[0], edges[1]);
    let area2 = length(n);
    let longest = edges.map(length).iter().copied().fold(0., f64::max);
    // Twice the area divided by the longest edge is the smallest altitude.
    if !area2.is_finite() || area2 <= tol * longest {
        return None;
    }
    Some(n.map(|x| x / area2))
}

fn project(t: Triangle, axis: Point) -> (f64, f64) {
    let [x, y, z] = t.map(|p| dot(p, axis));
    (x.min(y).min(z), x.max(y).max(z))
}

/// Classify two closed triangles, independent of winding.
///
/// Uses a 1e-9 mm distance tolerance, increased for floating-point roundoff
/// at large world coordinates. Non-finite inputs and triangles whose smallest
/// altitude is within tolerance count as separate. With floating-point
/// predicates, sub-tolerance gaps can count as contact,
/// narrow overlaps as touches, and nearly coincident faces as coplanar.
/// Extremely thin triangles and coordinates large enough to overflow products
/// are outside the intended range.
pub fn classify(a: [[f64; 3]; 3], b: [[f64; 3]; 3]) -> Contact {
    use self::Contact::*;

    let mut scale = 0.0_f64;
    let mut origin = a[0];
    for p in a.iter().chain(&b) {
        for i in 0..3 {
            if !p[i].is_finite() {
                return Separate;
            }
            scale = scale.max(p[i].abs());
            origin[i] = origin[i].min(p[i]);
        }
    }
    let tol = 1e-9_f64.max(16. * f64::EPSILON * scale);
    let ea = edges(a);
    let eb = edges(b);
    let (Some(na), Some(nb)) = (normal(ea, tol), normal(eb, tol)) else {
        return Separate;
    };

    // A transverse crossing requires each triangle to straddle the other's
    // plane strictly. An edge lying in that plane can only touch.
    let mut coplanar = true;
    let mut straddle = true;
    for (t, p, n) in [(a, b[0], nb), (b, a[0], na)] {
        let (lo, hi) = project(t.map(|v| sub(v, p)), n);
        if lo > tol || hi < -tol {
            return Separate;
        }
        coplanar &= lo >= -tol && hi <= tol;
        straddle &= lo < -tol && hi > tol;
    }

    // Project from a common local origin to limit cancellation. Test signed
    // separation, since one interval can collapse to a point inside the other.
    let a = a.map(|v| sub(v, origin));
    let b = b.map(|v| sub(v, origin));
    let mut boundary = !coplanar && !straddle;
    let mut separated = |axis: Point| {
        let len = length(axis);
        if len == 0. {
            return false;
        }
        let (amin, amax) = project(a, axis);
        let (bmin, bmax) = project(b, axis);
        let gap = (amin - bmax).max(bmin - amax);
        boundary |= gap >= -tol * len;
        gap > tol * len
    };

    // In-plane edge normals supply the missing axes for coplanar faces.
    // They also catch lateral gaps for almost parallel faces.
    for (edges, n) in [(ea, na), (eb, nb)] {
        for edge in edges {
            if separated(cross(n, edge)) {
                return Separate;
            }
        }
    }
    if !coplanar {
        // The remaining separating axes are perpendicular to an edge of each face.
        for u in ea {
            for v in eb {
                if separated(cross(u, v)) {
                    return Separate;
                }
            }
        }
    }

    if boundary {
        Touch
    } else if coplanar {
        Coplanar
    } else {
        Crossing
    }
}

#[cfg(test)]
mod tests {
    use super::{
        classify,
        Contact::{self, *},
        Triangle,
    };

    const A: Triangle = [[0., 0., 0.], [4., 0., 0.], [0., 4., 0.]];

    fn permutations([a, b, c]: Triangle) -> [Triangle; 6] {
        [
            [a, b, c],
            [b, c, a],
            [c, a, b],
            [a, c, b],
            [c, b, a],
            [b, a, c],
        ]
    }

    fn check(a: Triangle, b: Triangle, expected: Contact) {
        for x in permutations(a) {
            for y in permutations(b) {
                assert_eq!(classify(x, y), expected, "{x:?} against {y:?}");
                assert_eq!(classify(y, x), expected, "{y:?} against {x:?}");
            }
        }
    }

    #[test]
    fn transverse_interiors_and_boundary_only() {
        check(A, [[1., 1., -1.], [1., 1., 1.], [1., 2., 0.]], Crossing);
        check(A, [[1., 1., 0.], [1., 2., 0.], [1., 1., 1.]], Touch);
        check(A, [[1., 1., 0.], [1., 2., 1.], [2., 1., 1.]], Touch);
        check(A, [A[0], A[1], [0., 0., 1.]], Touch);
    }

    #[test]
    fn both_straddle_but_sections_only_meet_at_an_endpoint_or_miss() {
        let section = |y| [[1., y, -1.], [1., y, 1.], [1., 4., 0.]];
        check(A, section(3.), Touch);
        check(A, section(3. + 1e-6), Separate);
        check(A, section(3. - 1e-6), Crossing);
    }

    #[test]
    fn coplanar_area_containment_and_boundary() {
        check(A, A, Coplanar);
        check(A, [[1., 1., 0.], [1., 2., 0.], [2., 1., 0.]], Coplanar);
        check(A, [[-1., 2., 0.], [4., 2., 0.], [2., -1., 0.]], Coplanar);
        check(A, [A[1], A[2], [4., 4., 0.]], Touch);
        check(A, [A[1], [5., 0., 0.], [5., 1., 0.]], Touch);
    }

    #[test]
    fn normal_and_lateral_gaps() {
        let lift = |z| A.map(|[x, y, _]| [x, y, z]);
        check(A, lift(1e-6), Separate);
        check(A, lift(1e-11), Coplanar);
        check(A, [[4., 1e-6, 0.], [1e-6, 4., 0.], [4., 4., 0.]], Separate);
    }

    #[test]
    fn inclined_faces_far_from_origin() {
        let transform =
            |t: Triangle| t.map(|[x, y, z]| [1e7 + x + z, -2e7 + y + z, 3e7 + x + y - z]);
        let a = transform(A);
        check(
            a,
            transform([[1., 1., -1.], [1., 1., 1.], [1., 2., 0.]]),
            Crossing,
        );
        check(
            a,
            transform([[1., 1., 0.], [1., 2., 0.], [2., 1., 0.]]),
            Coplanar,
        );
        check(a, transform(A.map(|[x, y, _]| [x, y, 1e-5])), Separate);
    }

    #[test]
    fn invalid_and_degenerate() {
        check(A, [A[0]; 3], Separate);
        check(A, [A[0], A[1], [2., 0., 0.]], Separate);
        check(A, [A[0], A[1], [2., 1e-12, 0.]], Separate);
        check(A, [A[0], A[1], [0., f64::NAN, 0.]], Separate);
    }
}
