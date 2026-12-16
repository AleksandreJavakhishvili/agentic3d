//! Optional per-manifold receipts. Only point geometry and incoming speeds
//! need saving before projection. Use final solver loads, never sweep trials.
use super::{add, scale, vec3, World, V};
use crate::geometry::dot;

#[derive(Clone, Copy, Debug)]
pub struct Impact {
    pub pair: [usize; 2],
    pub normal: V,
    pub point: V,
    pub impulse: V,
    pub normal_impulse: f64,
    pub closing: f64,
    pub points: usize,
    pub subdivision: usize,
    pub within: f64,
}

pub(super) struct Contact {
    pub point: V,
    pub approach: f64,
    pub count: usize,
}

impl World {
    pub(super) fn report_impacts(
        &self,
        subdivision: usize,
        within: f64,
        sink: &mut dyn FnMut(Impact),
    ) {
        let points = &self.observed;
        if points.is_empty() {
            return;
        }
        let (axes, loads) = self.solve[5..].split_at(66 * points.len());
        let mut rows = axes.chunks_exact(66).zip(loads.chunks_exact(4));
        let mut start = 0;
        while start < points.len() {
            let count = points[start].count;
            let first = &axes[start * 66..];
            let normal = vec3(&first[4..]);
            let mut center = [0.; 3];
            let mut total = [0.; 3];
            let mut load = 0.;
            let mut closing: f64 = 0.;
            for contact in &points[start..start + count] {
                let (row, values) = rows.next().unwrap();
                let mut impulse = [0.; 3];
                for (axis, value) in row.chunks_exact(22).zip(values) {
                    impulse = add(impulse, vec3(&axis[4..]), *value);
                }
                total = add(total, impulse, 1.);
                let compression = dot(&impulse, &normal);
                if compression > 0. {
                    load += compression;
                    center = add(center, contact.point, compression);
                    closing = closing.max(-contact.approach);
                }
            }
            if load > 0. {
                let member = |i: f64| self.members[i as usize - 1];
                sink(Impact {
                    pair: [member(first[0]), member(first[1])],
                    normal,
                    point: scale(center, 1. / load),
                    impulse: total,
                    normal_impulse: load,
                    closing,
                    points: count,
                    subdivision,
                    within,
                });
            }
            start += count;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::world::{Body, Shape};

    #[test]
    fn elastic_wall_reversal_has_twice_the_incoming_momentum() {
        let wall = Body {
            shape: Shape::Box,
            ccd: false,
            half: [1., 5., 5.],
            position: [0.; 3],
            orientation: [0., 0., 0., 1.],
            velocity: [0.; 3],
            spin: [0.; 3],
            mass: None,
            friction: 0.,
            restitution: 1.,
        };
        let ball = Body {
            shape: Shape::Sphere,
            ccd: true,
            half: [1.; 3],
            position: [3., 0., 0.],
            velocity: [-100., 0., 0.],
            mass: Some(2.),
            ..wall
        };
        let mut world = World::with_timing(vec![wall, ball], [0.; 3], true).unwrap();
        let mut hits = Vec::new();
        for _ in 0..2 {
            world
                .step_reporting(0.02, |_, _| Ok(()), Some(&mut |hit| hits.push(hit)))
                .unwrap();
        }
        assert_eq!(hits.len(), 1);
        let hit = hits[0];
        assert_eq!(hit.pair, [1, 0]);
        assert_eq!(hit.points, 1);
        assert!((hit.within - 0.5).abs() < 1e-6);
        assert!((hit.point[0] - 1.).abs() < 1e-6);
        assert_eq!(hit.closing, 100.);
        assert_eq!(hit.normal_impulse, 400.);
        assert_eq!(hit.impulse, [400., 0., 0.]);
        assert_eq!(world.body(1).unwrap().velocity, [100., 0., 0.]);
    }
}
