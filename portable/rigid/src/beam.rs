//! Continuous sphere contact with a finite beam.
use crate::geometry::{cross, dot, norm2, sub, V};

fn distance_squared(p: V, a: V, b: V) -> f64 {
    let axis = sub(b, a);
    let offset = sub(p, a);
    let projection = dot(&offset, &axis);
    if projection <= 0.0 {
        return norm2(offset); // Also covers a point beam.
    }
    let length_squared = norm2(axis);
    if projection >= length_squared {
        return norm2(sub(p, b));
    }
    norm2(cross(offset, axis)) / length_squared
}

/// Returns true if a sphere starts strictly clear of segment AB and touches
/// it during linear motion to `end`. Tangency and contact at `end` count.
pub fn sphere_enters(
    start: [f64; 3],
    end: [f64; 3],
    radius: f64,
    a: [f64; 3],
    b: [f64; 3],
) -> bool {
    let r2 = radius * radius;
    if start == end || radius < 0.0 || distance_squared(start, a, b) <= r2 {
        return false;
    }

    // Boundary minima of the segment pair also cover parallel motion and caps.
    if distance_squared(end, a, b) <= r2
        || distance_squared(a, start, end) <= r2
        || distance_squared(b, start, end) <= r2
    {
        return true;
    }

    // For an interior minimum, both closest points on the infinite lines
    // must lie on their segments. Cross products avoid subtracting nearly
    // equal squared dot products when the directions are almost parallel.
    let motion = sub(end, start);
    let axis = sub(b, a);
    let normal = cross(motion, axis);
    let denom = norm2(normal);
    if denom == 0.0 {
        return false;
    }
    let offset = sub(a, start);
    let along_motion = dot(&cross(offset, axis), &normal);
    let along_axis = dot(&cross(offset, motion), &normal);
    let separation = dot(&offset, &normal);
    (0.0..=denom).contains(&along_motion)
        && (0.0..=denom).contains(&along_axis)
        && separation * separation <= r2 * denom
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: V = [-1., 0., 0.];
    const B: V = [1., 0., 0.];

    #[test]
    fn fast_transit_and_tangency() {
        let enters = |z| sphere_enters([0., -1e6, z], [0., 2e6, z], 1., A, B);
        assert!(enters(0.));
        assert!(enters(1.));
        assert!(!enters(1.000001));
        assert!(sphere_enters([0., 2., 0.], [0., 1., 0.], 1., A, B));
        assert!(!sphere_enters([0., 2., 0.], [0., 1.1, 0.], 1., A, B));
    }

    #[test]
    fn caps_and_point_beam() {
        let enters = |x| sphere_enters([x, -2., 0.], [x, 2., 0.], 0.5, A, B);
        assert!(enters(-1.5));
        assert!(enters(1.4));
        assert!(!enters(1.51));
        assert!(sphere_enters([-3., 0., 0.], [3., 0., 0.], 0.5, A, A));
    }

    #[test]
    fn requires_motion_from_outside() {
        let outside = [0., 2., 0.];
        for start in [outside, [0., 0., 0.], [0., -1., 0.], [1.5, 0., 0.]] {
            assert!(!sphere_enters(start, outside, 1., A, B));
        }
    }

    #[test]
    fn oblique_beam_and_motion() {
        let a = [-2., -2., -2.];
        let b = [2., 2., 2.];
        // The common normal is parallel to (1, -2, 1).
        let enters = |r| sphere_enters([0., -4., -2.], [2., 0., 4.], r, a, b);
        assert!(enters(2.5));
        assert!(!enters(2.4));
    }

    #[test]
    fn near_parallel_interior_minimum() {
        let enters = |z| sphere_enters([-2., -1e-9, z], [2., 1e-9, z], 1e-10, A, B);
        assert!(enters(0.));
        assert!(!enters(2e-10));
    }
}
