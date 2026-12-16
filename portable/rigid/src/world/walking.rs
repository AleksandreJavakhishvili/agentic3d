pub(super) mod platform;
pub(super) mod surface;
use super::{Rigid, World};
use crate::{
    geometry::{add, dot, length, scale, sub, V},
    walk::{Command, Hit, Motion},
};
use std::cell::Cell;

#[derive(Clone, Copy)]
pub(super) struct Motor {
    pub inverse: f64,
    acceleration: f64,
    pub velocity: V,
}
impl Motor {
    fn approach(self, command: &Command) -> V {
        let target = command.horizontal_motion(1.);
        let delta = sub(target, self.velocity);
        let limit = self.acceleration * command.dt;
        let distance = length(delta);
        if distance <= limit {
            target
        } else {
            add(self.velocity, delta, limit / distance)
        }
    }
}
impl Rigid {
    pub(super) fn receive_motor_impulse(&mut self, solved: V) {
        // Keep platform travel out of the motor's own velocity. Each CCD
        // pass sees the previous pass's solved velocity without reapplying drive.
        if let (Some(m), Some(drive)) = (&mut self.motor, &mut self.walker_drive) {
            let change = sub(solved, *drive);
            m.velocity = add(m.velocity, [change[0], change[1], 0.], 1.);
            *drive = solved;
        }
    }
}
impl World {
    /// Configure horizontal drive. The controller owns upright posture,
    /// jumping and support. Mass affects the rigid impulse solve only.
    pub fn set_walk_motor(
        &mut self,
        id: usize,
        mass_kg: f64,
        force_n: f64,
    ) -> Result<(), &'static str> {
        if id >= self.fixed
            || !self.spawns.contains_key(&id)
            || !(1e-6..=1e6).contains(&mass_kg)
            || !(1e-6..=1e6).contains(&force_n)
        {
            return Err("Expected walker and motor mass and force in [1e-6,1e6]");
        }
        self.bodies[id].motor = Some(Motor {
            inverse: 1. / mass_kg,
            acceleration: 1000. * force_n / mass_kg,
            velocity: [0.; 3],
        });
        Ok(())
    }
    pub fn motor_velocity(&self, id: usize) -> Option<[f64; 2]> {
        self.bodies
            .get(id)?
            .motor
            .map(|m| [m.velocity[0], m.velocity[1]])
    }

    /// Resolve one character against the current world. Additional characters
    /// observe earlier changes in body order. Sensors never obstruct a walk.
    pub fn walk(
        &mut self,
        id: usize,
        command: &Command,
        vertical_speed: f64,
    ) -> Result<Motion, &'static str> {
        self.walk_with_platforms(id, command, vertical_speed, &[])
    }
    pub fn walk_with_platforms(
        &mut self,
        id: usize,
        command: &Command,
        vertical_speed: f64,
        paths: &[platform::PlatformPath],
    ) -> Result<Motion, &'static str> {
        let actor = self
            .bodies
            .get(id)
            .filter(|b| b.inverse == 0. && self.spawns.contains_key(&id) && !b.sensor && b.enabled)
            .ok_or("Expected enabled kinematic walker")?;
        let mut velocity = actor.motor.map(|m| m.approach(command));
        let mut body = actor.body;
        body.half = body.half.map(|x| x - command.skin);
        let mut probe = Rigid::new(body)?;
        let budget = Cell::new(200_000usize);
        let surface = |id| self.walk_target(id, &budget, false);
        let rider = probe.clone();
        let mut cast =
            |origin: V, d: V, skip: Option<usize>| -> Result<Option<Hit>, &'static str> {
                let distance = length(d);
                if distance == 0. {
                    return Ok(None);
                }
                probe.body.position = origin;
                let mut best = self.walk_cast(id, &probe, d, skip, &budget, false)?;
                if let Some(hit) = &mut best {
                    hit.fraction = (hit.fraction - command.skin / -dot(&d, &hit.normal)).max(0.);
                }
                Ok(best)
            };
        let mut pending = [0.; 3];
        let mut motion = command.advance_with_walls(
            body.position,
            vertical_speed,
            velocity.map_or_else(
                || command.horizontal_motion(command.dt),
                |v| scale(v, command.dt),
            ),
            |p, d| cast(p, d, None),
            |other, wall, rejected| {
                // Static walls cancel inward velocity. Dynamic blockers instead
                // supply their reaction through the shared contact solver.
                if other >= self.fixed {
                    pending = add(pending, wall, -rejected);
                } else {
                    if let Some(v) = &mut velocity {
                        *v = add(*v, wall, -dot(v, &wall).min(0.));
                    }
                }
            },
        )?;
        let untransported = motion.position;
        if motion.grounded {
            if let Some(path) = paths.iter().find(|p| Some(p.id) == motion.support) {
                platform::carry(
                    surface(path.id),
                    &rider,
                    vertical_speed,
                    path,
                    command,
                    &mut motion,
                    |p, d| cast(p, d, Some(path.id)),
                )?;
            }
        }
        for path in paths {
            let platform = self.bodies.get(path.id).ok_or("Invalid platform index")?;
            if path.id == id
                || platform.sensor
                || !actor.allows_pair(platform)
                || (motion.grounded && motion.support == Some(path.id))
            {
                continue;
            }
            platform::push(
                surface(path.id),
                &rider,
                vertical_speed,
                path,
                command,
                &mut motion,
                |p, d| cast(p, d, Some(path.id)),
            )?;
        }
        if !length(motion.position).is_finite() || !motion.vertical_speed.is_finite() {
            return Err("Invalid walking pose");
        }
        if let Some(v) = velocity {
            self.bodies[id].motor.as_mut().unwrap().velocity = v;
        }
        if self.has_dynamics() {
            // Side contacts see the requested motor speed plus any platform
            // transport. Vertical contact speed follows the resolved rise/fall.
            let mut drive = add(
                velocity.unwrap_or_else(|| command.horizontal_motion(1.)),
                sub(motion.position, untransported),
                1. / command.dt,
            );
            drive[2] = (motion.position[2] - body.position[2]) / command.dt;
            if !length(drive).is_finite() {
                return Err("Invalid walker contact velocity");
            }
            self.bodies[id].walker_drive = Some(drive);
            self.pending_walk.retain(|&(actor, _)| actor != id);
            if length(pending) > 1e-10 {
                self.pending_walk.push((id, pending));
            }
        }
        self.bodies[id].body.position = motion.position;
        Ok(motion)
    }

    fn walk_target<'a>(
        &'a self,
        id: usize,
        budget: &'a Cell<usize>,
        after_drift: bool,
    ) -> surface::Target<'a> {
        surface::Target {
            id,
            initial: &self.bodies[id],
            mesh: self.walk_surfaces.get(&id),
            budget,
            after_drift,
        }
    }

    fn walk_cast(
        &self,
        id: usize,
        probe: &Rigid,
        d: V,
        skip: Option<usize>,
        budget: &Cell<usize>,
        after_drift: bool,
    ) -> Result<Option<Hit>, &'static str> {
        let actor = &self.bodies[id];
        let origin = probe.body.position;
        let mut best: Option<Hit> = None;
        for (j, target) in self.bodies.iter().enumerate() {
            if id == j || skip == Some(j) || target.sensor || !actor.allows_pair(target) {
                continue;
            }
            let shape = self.walk_target(j, budget, after_drift);
            let r = probe.bound + shape.bound();
            if (0..3).any(|k| {
                let x = target.body.position[k] - origin[k];
                x < d[k].min(0.) - r || x > d[k].max(0.) + r
            }) {
                continue;
            }
            if let Some(hit) = shape.cast(probe, target, d)? {
                if best.is_none_or(|h| hit.fraction < h.fraction) {
                    best = Some(hit);
                }
            }
        }

        Ok(best)
    }
    // Recast just the blocked horizontal displacement after rigid drift.
    // A separating load makes room for a second push. A stopped load or
    // another obstacle still limits the motor, even on a subdivided step.
    pub(super) fn follow_loads(&mut self, fraction: f64) -> Result<(), &'static str> {
        for &(id, pending) in &self.pending_walk {
            let actor = &self.bodies[id];
            let travel = scale(pending, fraction);
            let budget = Cell::new(200_000);
            let part = self
                .walk_cast(id, actor, travel, None, &budget, true)?
                .map_or(1., |hit| hit.fraction);
            let actor = &mut self.bodies[id];
            actor.body.position = add(actor.body.position, travel, part);
            actor.travel = add(actor.travel, travel, part);
        }
        Ok(())
    }
}
