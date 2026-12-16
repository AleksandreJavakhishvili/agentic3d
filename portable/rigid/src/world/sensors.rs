//! Nonblocking primitive overlaps. A solver subdivision can reveal a transit,
//! but only the final sample of each authored substep commits membership.
use super::{arc, Body, World};

#[derive(Default)]
pub struct Sensors {
    previous: Vec<Body>,
    pairs: Vec<Pair>,
    inside: Vec<(usize, usize)>,
    events: Vec<(usize, usize, bool, u8)>,
}
struct Pair {
    sensor: usize,
    actor: usize,
    inside: bool,
    crossed: bool,
}

impl World {
    /// Install a fixed sensor set after creating the world. Keep layer masks
    /// available for queries while removing sensor contacts from the solver.
    pub fn sensors(&mut self, indices: &[usize]) -> Result<Sensors, &'static str> {
        if indices.iter().any(|&i| i >= self.bodies.len()) {
            return Err("Invalid sensor index");
        }
        for body in &mut self.bodies {
            body.sensor = false;
        }
        for &i in indices {
            self.bodies[i].sensor = true;
        }
        let mut sensors = Sensors::default();
        if !indices.is_empty() {
            for (i, _) in self.bodies.iter().enumerate().filter(|(_, b)| b.sensor) {
                for (j, _) in self.bodies.iter().enumerate().filter(|(_, b)| !b.sensor) {
                    sensors.pairs.push(Pair {
                        sensor: i,
                        actor: j,
                        inside: false,
                        crossed: false,
                    });
                }
            }
            sensors.previous.extend(self.bodies().copied());
        }
        Ok(sensors)
    }
}
impl Sensors {
    /// Override world-index order when a host uses stable names for events.
    pub fn order_by<K: Ord>(&mut self, key: impl Fn(usize) -> K) {
        self.pairs
            .sort_by_key(|pair| (key(pair.sensor), key(pair.actor)));
    }
    pub fn active(&self) -> bool {
        !self.previous.is_empty()
    }
    /// Start again at the current poses. Never sweep through a reset teleport.
    pub fn begin(&mut self, world: &World) {
        self.events.clear();
        for (p, b) in self.previous.iter_mut().zip(world.bodies()) {
            *p = *b;
        }
    }
    pub fn sample(&mut self, world: &World, substep: u8, last: bool) -> Result<(), &'static str> {
        if !self.active() {
            return Ok(());
        }
        if self.previous.len() != world.bodies.len() {
            return Err("Sensor world size changed");
        }
        for pair in &mut self.pairs {
            let (i, j) = (pair.sensor, pair.actor);
            let (a, b) = (&world.bodies[i], &world.bodies[j]);
            let allowed = a.enabled
                && b.enabled
                && (a.groups >> 16) & b.groups != 0
                && (b.groups >> 16) & a.groups != 0;
            let (hit, crossed) = if allowed {
                arc::overlap(
                    a,
                    b,
                    &self.previous[i],
                    &self.previous[j],
                    !pair.inside && !pair.crossed,
                )?
            } else {
                (false, false)
            };
            pair.crossed |= crossed;
            if !last {
                pair.crossed |= hit;
                continue;
            }
            if !pair.inside && (hit || pair.crossed) {
                self.events.push((i, j, true, substep));
            }
            if !hit && (pair.inside || pair.crossed) {
                self.events.push((i, j, false, substep));
            }
            if hit && !pair.inside {
                self.inside.push((i, j));
            }
            if !hit && pair.inside {
                self.inside.retain(|p| *p != (i, j));
            }
            pair.inside = hit;
            pair.crossed = false;
        }
        for (p, b) in self.previous.iter_mut().zip(world.bodies()) {
            *p = *b;
        }
        Ok(())
    }
    pub fn overlaps(&self) -> &[(usize, usize)] {
        &self.inside
    }
    /// (sensor, actor, entering, one-based substep), in observation order.
    pub fn events(&self) -> &[(usize, usize, bool, u8)] {
        &self.events
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{geometry::xyz_rotation, world::Shape};
    fn cube(shape: Shape, x: f64, dynamic: bool) -> Body {
        Body {
            shape,
            ccd: dynamic,
            half: [1.; 3],
            position: [x, 0., 0.],
            orientation: [0., 0., 0., 1.],
            velocity: [0.; 3],
            spin: [0.; 3],
            mass: dynamic.then_some(1.),
            friction: 0.,
            restitution: 0.,
        }
    }
    #[test]
    fn fast_transits_never_deflect_the_actor() {
        use Shape::*;
        for sensor in [Box, Cylinder, Sphere] {
            for actor in [Box, Cylinder, Sphere] {
                let mut moving = cube(actor, -12., true);
                moving.velocity = [1000., 0., 0.];
                let mut w = World::new(vec![cube(sensor, 0., false), moving], [0.; 3]).unwrap();
                let mut track = w.sensors(&[0]).unwrap();
                track.begin(&w);
                w.step_observed(0.02, |w, t| track.sample(w, 1, t == 1.))
                    .unwrap();
                assert_eq!(track.events(), [(0, 1, true, 1), (0, 1, false, 1)]);
                assert!(track.overlaps().is_empty() && w.contacts().next().is_none());
                assert_eq!(w.body(1).unwrap().velocity, moving.velocity);
            }
        }
    }
    #[test]
    fn rotation_crosses_between_separated_endpoints() {
        let mut beam = cube(Shape::Box, 0., true);
        beam.half = [6., 0.1, 0.1];
        beam.orientation = xyz_rotation([0., 0., -45.]);
        let mut w = World::new(vec![cube(Shape::Sphere, 5., false), beam], [0.; 3]).unwrap();
        let mut track = w.sensors(&[0]).unwrap();
        track.begin(&w);
        w.bodies[1].body.orientation = xyz_rotation([0., 0., 45.]);
        track.sample(&w, 1, true).unwrap();
        assert_eq!(track.events(), [(0, 1, true, 1), (0, 1, false, 1)]);
    }
    #[test]
    fn subdivision_filter_disable_and_reset_boundaries() {
        let mut w = World::new(
            vec![cube(Shape::Box, 0., false), cube(Shape::Sphere, -5., true)],
            [0.; 3],
        )
        .unwrap();
        let mut track = w.sensors(&[0]).unwrap();
        track.begin(&w);
        w.bodies[1].body.position[0] = 0.;
        track.sample(&w, 1, false).unwrap();
        assert!(track.events().is_empty());
        track.sample(&w, 1, true).unwrap();
        assert_eq!(track.overlaps(), [(0, 1)]);
        w.set_collision_groups(0, 1, 0).unwrap();
        track.sample(&w, 2, true).unwrap();
        w.set_collision_groups(0, 1, 1).unwrap();
        track.sample(&w, 3, true).unwrap();
        w.set_enabled(0, false).unwrap();
        track.sample(&w, 4, true).unwrap();
        assert_eq!(
            track.events(),
            [
                (0, 1, true, 1),
                (0, 1, false, 2),
                (0, 1, true, 3),
                (0, 1, false, 4)
            ]
        );
        w.set_enabled(0, true).unwrap();
        w.bodies[1].body.position[0] = 5.;
        track.begin(&w);
        track.sample(&w, 1, true).unwrap();
        w.bodies[1].body.position[0] = -5.;
        track.begin(&w);
        track.sample(&w, 1, true).unwrap();
        assert!(track.events().is_empty());
    }
}
