pub(super) mod platform;
pub(super) mod surface;
use super::{Rigid, World};
use crate::{
    geometry::{add, dot, length, sub, V},
    walk::{Command, Hit, Motion},
};

impl World {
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
        let mut body = actor.body;
        body.half = body.half.map(|x| x - command.skin);
        let mut probe = Rigid::new(body)?;
        let budget = std::cell::Cell::new(200_000usize);
        let surface = |id| surface::Target {
            id,
            initial: &self.bodies[id],
            mesh: self.walk_surfaces.get(&id),
            budget: &budget,
        };
        let rider = probe.clone();
        let mut cast =
            |origin: V, d: V, skip: Option<usize>| -> Result<Option<Hit>, &'static str> {
                let distance = length(d);
                if distance == 0. {
                    return Ok(None);
                }
                probe.body.position = origin;
                let mut best: Option<Hit> = None;
                for (j, target) in self.bodies.iter().enumerate() {
                    if id == j || skip == Some(j) || target.sensor || !actor.allows_pair(target) {
                        continue;
                    }
                    let shape = surface(j);
                    let r = probe.bound + shape.bound();
                    if (0..3).any(|k| {
                        let x = target.body.position[k] - origin[k];
                        x < d[k].min(0.) - r || x > d[k].max(0.) + r
                    }) {
                        continue;
                    }
                    if let Some(hit) = shape.cast(&probe, target, d)? {
                        if best.is_none_or(|h| hit.fraction < h.fraction) {
                            best = Some(hit);
                        }
                    }
                }
                if let Some(hit) = &mut best {
                    hit.fraction = (hit.fraction - command.skin / -dot(&d, &hit.normal)).max(0.);
                }
                Ok(best)
            };
        let mut motion = command.advance(body.position, vertical_speed, |p, d| cast(p, d, None))?;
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
        if self.has_dynamics() {
            // Side contacts see the requested motor speed plus any platform
            // transport. Vertical contact speed follows the resolved rise/fall.
            let mut drive = add(
                command.horizontal_motion(1.),
                sub(motion.position, untransported),
                1. / command.dt,
            );
            drive[2] = (motion.position[2] - body.position[2]) / command.dt;
            if !length(drive).is_finite() {
                return Err("Invalid walker contact velocity");
            }
            self.bodies[id].walker_drive = Some(drive);
        }
        self.bodies[id].body.position = motion.position;
        Ok(motion)
    }
}
