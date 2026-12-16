//! Signed contact of a point, ball or linearly tapered link against a solid.
//! The normal points from the obstacle toward the query. Positive depth
//! denotes penetration, negative depth denotes a separating gap.
use super::{
    dot,
    geometry::{add, local, rotate, scale, sub, vec3, Q, V},
    hypot,
};

pub(crate) mod arc;
pub(crate) mod strand;
pub(crate) mod sweep;

pub(super) struct Hit {
    pub(super) normal: V,
    pub(super) depth: f64,
}
struct Solid {
    shape: Shape,
    center: V,
    rotation: Q,
}
#[derive(Clone, Copy)]
enum Shape {
    Sphere(f64),
    Box(V),
    Cylinder(f64, f64),
}

pub(super) fn cylinder([x, y, z]: V, r: f64, h: f64) -> Hit {
    let radial = hypot(x, y);
    let side = radial - r;
    let cap = z.abs() - h;
    let sign = if z < 0. { -1. } else { 1. };
    let rim = side > 0. && cap > 0.;
    if !rim && cap >= side {
        return Hit {
            normal: [0., 0., sign],
            depth: -cap,
        };
    }
    let mut normal = if radial > 0. {
        [x / radial, y / radial, 0.]
    } else {
        [1., 0., 0.]
    };
    let distance = if rim {
        let d = hypot(side, cap);
        normal = scale([normal[0] * side, normal[1] * side, sign * cap], 1. / d);
        d
    } else {
        side
    };
    Hit {
        normal,
        depth: -distance,
    }
}

fn ball(delta: V, r: f64, margin: f64) -> Option<Hit> {
    let d2 = dot(&delta, &delta);
    if d2 > (r + margin) * (r + margin) {
        return None;
    }
    let d = d2.sqrt();
    Some(Hit {
        normal: if d > 1e-12 {
            scale(delta, 1. / d)
        } else {
            [1., 0., 0.]
        },
        depth: r - d,
    })
}

impl Solid {
    fn parse(p: &[f64]) -> Option<Self> {
        if !p[..11].iter().all(|x| x.is_finite()) || p[8..11].iter().any(|x| *x < 0.) {
            return None;
        }
        let shape = match p[0] {
            0. => Shape::Box(vec3(&p[8..])),
            1. => Shape::Sphere(p[8]),
            2. => Shape::Cylinder(p[8].max(p[9]), p[10]),
            _ => return None,
        };
        Some(Self {
            shape,
            center: vec3(&p[1..]),
            rotation: [p[4], p[5], p[6], p[7]],
        })
    }

    fn contact(&self, point: V, r: f64, margin: f64) -> Option<Hit> {
        let delta = sub(point, self.center);
        let mut hit = match self.shape {
            Shape::Sphere(radius) => return ball(delta, r + radius, margin),
            Shape::Cylinder(radius, h) => {
                let mut hit = cylinder(local(self.rotation, delta), radius, h);
                if -hit.depth > r + margin {
                    return None;
                }
                hit.depth += r;
                hit
            }
            Shape::Box(half) => {
                let q = local(self.rotation, delta);
                let nearest = std::array::from_fn(|i| q[i].clamp(-half[i], half[i]));
                let offset = sub(q, nearest);
                let mut hit = ball(offset, r, margin)?;
                if dot(&offset, &offset) <= 1e-24 {
                    // For a center inside the solid use the closest exit face.
                    // Resolve ties in x, y, z order for deterministic reactions.
                    let mut axis = 0;
                    let mut gap = f64::INFINITY;
                    for i in 0..3 {
                        let d = half[i] - nearest[i].abs();
                        if d < gap {
                            axis = i;
                            gap = d
                        }
                    }
                    hit.normal = [0.; 3];
                    hit.normal[axis] = if nearest[axis] < 0. { -1. } else { 1. };
                    hit.depth = r + gap;
                }
                hit
            }
        };
        hit.normal = rotate(self.rotation, hit.normal);
        Some(hit)
    }

    // Convex distance minus an affine radius is convex along the link.
    // Bracket the minimum by its directional derivative. The endpoint
    // checks also cover zero-length links and unilateral contacts.
    fn link(
        &self,
        start: V,
        end: V,
        r: f64,
        tip: f64,
        iterations: usize,
    ) -> Option<(Hit, f64, f64)> {
        let delta = sub(end, start);
        let sample = |t: f64| {
            let hit = self.contact(add(start, delta, t), r * (1. - t) + t * tip, f64::INFINITY)?;
            let slope = dot(&hit.normal, &delta) + r - tip;
            Some((hit, t, slope))
        };
        // A uniform link against a sphere minimizes center distance.
        // Tapered profiles still need the derivative of the varying radius.
        if r == tip && matches!(self.shape, Shape::Sphere(_)) {
            let square = dot(&delta, &delta);
            if square == 0. {
                return sample(0.);
            }
            let t = dot(&sub(self.center, start), &delta) / square;
            return sample(t.clamp(0., 1.));
        }
        let left = sample(0.)?;
        if left.2 >= 0. {
            return Some(left);
        }
        let right = sample(1.)?;
        if right.2 <= 0. {
            return Some(right);
        }
        let (mut lo, mut hi) = (0., 1.);
        for _ in 0..iterations {
            let mid = (lo + hi) * 0.5;
            let hit = sample(mid)?;
            if hit.2 == 0. {
                return Some(hit);
            }
            if hit.2 < 0. {
                lo = mid
            } else {
                hi = mid
            }
        }
        sample((lo + hi) * 0.5)
    }
}

// [shape, center(3), rotation(4), half sizes(3), iterations, margin,
//  start(3), radius, end(3), tip radius | normal(3), depth, t, slope].
// iterations = -1 selects a single sphere, mode 3 a local cylinder query.
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() != 27 || !p[13..16].iter().all(|x| x.is_finite()) {
        return -1;
    }
    let start = vec3(&p[13..]);
    let result = if p[0] == 3. {
        if ![p[8], p[10]].iter().all(|x| x.is_finite() && *x >= 0.) {
            return -1;
        }
        Some((cylinder(start, p[8], p[10]), 0., 0.))
    } else {
        let Some(solid) = Solid::parse(p) else {
            return -1;
        };
        if !p[16].is_finite() || p[16] < 0. || !(-1.0..=64.).contains(&p[11]) || p[11].fract() != 0.
        {
            return -1;
        }
        if p[11] == -1. {
            if p[12].is_nan() || p[12] < 0. {
                return -1;
            }
            solid.contact(start, p[16], p[12]).map(|hit| (hit, 0., 0.))
        } else {
            if !p[17..21].iter().all(|x| x.is_finite()) || p[20] < 0. {
                return -1;
            }
            solid.link(start, vec3(&p[17..]), p[16], p[20], p[11] as usize)
        }
    };
    let Some((hit, t, slope)) = result else {
        return 0;
    };
    p[21..24].copy_from_slice(&hit.normal);
    p[24..].copy_from_slice(&[hit.depth, t, slope]);
    if p[21..].iter().all(|x| x.is_finite()) {
        1
    } else {
        -1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deepest_link_point_and_endpoint_limits() {
        let solid = Solid {
            center: [0.; 3],
            rotation: [0., 0., 0., 1.],
            shape: Shape::Sphere(1.),
        };
        let (hit, t, slope) = solid
            .link([-2., 1., 0.], [2., 1., 0.], 0.25, 0.25, 36)
            .unwrap();
        assert_eq!(
            (hit.normal, hit.depth, t, slope),
            ([0., 1., 0.], 0.25, 0.5, 0.)
        );
        let (_, t, _) = solid.link([1., 0., 0.], [1., 0., 0.], 0., 0.3, 36).unwrap();
        assert_eq!(t, 1.);
        let (_, t, _) = solid.link([1., 0., 0.], [3., 0., 0.], 0.3, 0., 36).unwrap();
        assert_eq!(t, 0.);
    }
    #[test]
    fn cylinder_rim_cap_and_axis() {
        let hit = cylinder([4., 0., 6.], 1., 2.);
        assert_eq!(hit.depth, -5.);
        assert!((hit.normal[0] - 0.6).abs() < 1e-15);
        assert_eq!(hit.normal[2], 0.8);
        assert_eq!(cylinder([0.; 3], 1., 2.).normal, [1., 0., 0.]);
        assert_eq!(cylinder([0., 0., -2.], 1., 2.).normal, [0., 0., -1.]);
    }
    #[test]
    fn bounded_search_and_recovery() {
        let mut p = [0.; 27];
        p[7] = 1.;
        p[8..11].fill(1.);
        p[11] = 65.;
        assert_eq!(run(&mut p), -1);
        p[11] = 36.;
        p[20] = f64::NAN;
        assert_eq!(run(&mut p), -1);
        p[11] = -1.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(&p[21..25], &[1., 0., 0., 1.]);
        p[13] = 2.;
        assert_eq!(run(&mut p), 0);
        p[12] = f64::INFINITY;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[24], -1.);
        assert_eq!(run(&mut p[..26]), -1);
    }
}
