//! Single-collider ray intersections following the SDK's collider queries.
use super::{Body, Shape};
use crate::geometry::{add, length, local, norm2, normalized, rotate, sub, V};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hit {
    pub distance: f64,
    pub normal: [f64; 3],
    pub point: [f64; 3],
}

/// First forward surface in world space, including both endpoints.
/// The direction must be unit length. Interior starts return the exit surface.
pub fn cast(body: &Body, origin: [f64; 3], direction: [f64; 3], max_distance: f64) -> Option<Hit> {
    let o = local(body.orientation, sub(origin, body.position));
    let d = normalized(local(body.orientation, direction));
    let [x, y, z] = body.half;
    let (t, normal) = match body.shape {
        Shape::Box => box_hit(o, d, body.half),
        Shape::Sphere => sphere(o, d, x.max(y).max(z)),
        Shape::Cylinder => cylinder(o, d, x.max(y), z),
    }?;
    if !t.is_finite() || !(0. ..=max_distance).contains(&t) {
        return None;
    }
    Some(Hit {
        distance: t.abs(),
        normal: normalized(rotate(body.orientation, normal)),
        point: add(origin, direction, t),
    })
}

fn box_hit(o: V, d: V, half: V) -> Option<(f64, V)> {
    let mut enter = f64::NEG_INFINITY;
    let mut exit = f64::INFINITY;
    for i in 0..3 {
        if d[i] == 0. {
            if o[i].abs() > half[i] {
                return None;
            }
            continue;
        }
        let inv = d[i].recip();
        let far = half[i].copysign(d[i]);
        enter = enter.max((-far - o[i]) * inv);
        exit = exit.min((far - o[i]) * inv);
        if enter > exit || exit < 0. {
            return None;
        }
    }
    // Three.js measures distance from the intersection point. At edges
    // choose the smallest face gap, preferring X then Y then Z on ties.
    let p = add(o, d, if enter >= 0. { enter } else { exit });
    let gap = sub(half, p.map(f64::abs));
    let mut axis = 0;
    for i in 1..3 {
        if gap[i] < gap[axis] {
            axis = i;
        }
    }
    let mut normal = [0.; 3];
    normal[axis] = p[axis].signum();
    Some((length(sub(p, o)), normal))
}

fn sphere(o: V, d: V, radius: f64) -> Option<(f64, V)> {
    // Project before squaring to preserve small offsets on long rays.
    let center = -crate::dot(&o, &d);
    let delta = radius * radius - norm2(add(o, d, center));
    if delta < 0. {
        return None;
    }
    let half = delta.sqrt();
    let t = if center >= half {
        center - half
    } else {
        center + half
    };
    Some((t, normalized(add(o, d, t))))
}

fn cylinder(o: V, d: V, radius: f64, half_height: f64) -> Option<(f64, V)> {
    // Check caps first so they win exact ties with the wall.
    let mut best = f64::INFINITY;
    let mut normal = [0.; 3];
    if d[2] != 0. {
        for sign in [-1., 1.] {
            let t = (sign * half_height - o[2]) / d[2];
            if t >= 0. && t < best && (o[0] + t * d[0]).hypot(o[1] + t * d[1]) <= radius {
                best = t;
                normal = [0., 0., sign];
            }
        }
    }
    let speed = d[0].hypot(d[1]);
    if speed > 0. {
        let (x, y) = (d[0] / speed, d[1] / speed);
        let center = -(o[0] * x + o[1] * y);
        let perpendicular = o[0] * y - o[1] * x;
        let delta = radius * radius - perpendicular * perpendicular;
        if delta >= 0. {
            let half = delta.sqrt();
            for t in [(center - half) / speed, (center + half) / speed] {
                if t >= 0. && t < best && (o[2] + t * d[2]).abs() <= half_height {
                    best = t;
                    normal = normalized([o[0] + t * d[0], o[1] + t * d[1], 0.]);
                }
            }
        }
    }
    best.is_finite().then_some((best, normal))
}

#[cfg(test)]
mod tests {
    use super::*;

    const X: V = [1., 0., 0.];
    const Z: V = [0., 0., 1.];

    fn body(shape: Shape) -> Body {
        Body {
            shape,
            half: [1., 2., 3.],
            position: [0.; 3],
            orientation: [0., 0., 0., 1.],
            velocity: [0.; 3],
            spin: [0.; 3],
            mass: None,
            friction: 0.,
            restitution: 0.,
            ccd: false,
        }
    }

    #[test]
    fn interior_exits_and_inclusive_boundaries() {
        for (shape, r) in [(Shape::Box, 1.), (Shape::Sphere, 3.), (Shape::Cylinder, 2.)] {
            let b = body(shape);
            let p = [r, 0., 0.];
            assert_eq!(
                cast(&b, [0.; 3], X, r),
                Some(Hit {
                    distance: r,
                    point: p,
                    normal: X
                })
            );
            assert!(cast(&b, [0.; 3], X, r - 1e-10).is_none());
            for d in [X, [-1., 0., 0.]] {
                assert_eq!(cast(&b, p, d, 0.).unwrap().normal, X);
            }
            assert!(cast(&b, [4., 0., 0.], X, 10.).is_none());
        }
    }

    #[test]
    fn translated_rotated_colliders_return_world_hits() {
        // Exact cyclic permutation: local X becomes Y, Z becomes X.
        for (shape, r) in [(Shape::Box, 1.), (Shape::Sphere, 3.), (Shape::Cylinder, 2.)] {
            let mut b = body(shape);
            b.position = [10., 4., -2.];
            b.orientation = [0.5; 4];
            let hit = cast(&b, [10., 10., -2.], [0., -1., 0.], 6.).unwrap();
            assert_eq!(hit.distance, 6. - r);
            assert_eq!(hit.point, [10., 4. + r, -2.]);
            assert_eq!(hit.normal, [0., 1., 0.]);
            assert_eq!(cast(&b, b.position, X, 3.).unwrap().distance, 3.);
        }
    }

    #[test]
    fn parallel_box_ray_on_edge_prefers_x() {
        let b = body(Shape::Box);
        let hit = cast(&b, [1., 2., -5.], Z, 2.).unwrap();
        assert_eq!(hit.normal, X);
        assert_eq!(hit.point, [1., 2., -3.]);
        assert!(cast(&b, [1.01, 2., -5.], Z, 10.).is_none());
    }

    #[test]
    fn long_tangents_preserve_radial_offset() {
        for (shape, r) in [(Shape::Sphere, 3.), (Shape::Cylinder, 2.)] {
            let b = body(shape);
            let hit = cast(&b, [-1e8, r, 0.], X, 1e8).unwrap();
            assert_eq!(hit.distance, 1e8);
            assert_eq!(hit.normal, [0., 1., 0.]);
            assert!(cast(&b, [-1e8, r + 1e-8, 0.], X, 1e8).is_none());
        }
    }

    #[test]
    fn cylinder_caps_and_finite_wall() {
        let b = body(Shape::Cylinder);
        let hit = cast(&b, [3., 0., 4.], normalized([-1., 0., -1.]), 2.).unwrap();
        assert_eq!(hit.normal, Z);
        assert_eq!(hit.point, [2., 0., 3.]);
        assert_eq!(
            cast(&b, [0., 0., -5.], Z, 2.).unwrap().normal,
            [0., 0., -1.]
        );
        assert!(cast(&b, [2.01, 0., -5.], Z, 10.).is_none());
        assert!(cast(&b, [-4., 0., 3.01], X, 10.).is_none());
    }
}
