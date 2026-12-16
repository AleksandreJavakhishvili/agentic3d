pub(super) mod surface;
use super::{arc, Rigid, World};
use crate::{
    geometry::{dot, length, V},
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
        let actor = self
            .bodies
            .get(id)
            .filter(|b| b.inverse == 0. && self.spawns.contains_key(&id) && !b.sensor && b.enabled)
            .ok_or("Expected enabled kinematic walker")?;
        let mut body = actor.body;
        body.half = body.half.map(|x| x - command.skin);
        let mut probe = Rigid::new(body)?;
        let mut budget = 200_000usize;
        let cast = |origin: V, d: V| -> Result<Option<Hit>, &'static str> {
            let distance = length(d);
            if distance == 0. {
                return Ok(None);
            }
            probe.body.position = origin;
            let mut best: Option<Hit> = None;
            for (j, target) in self.bodies.iter().enumerate() {
                if id == j || target.sensor || !actor.allows_pair(target) {
                    continue;
                }
                if let Some(mesh) = self.walk_surfaces.get(&j) {
                    if let Some(hit) = mesh.cast(j, &probe.body, probe.bound, d, &mut budget)? {
                        if best.is_none_or(|h| hit.fraction < h.fraction) {
                            best = Some(hit);
                        }
                    }
                    continue;
                }
                let r = probe.bound + target.bound;
                if (0..3).any(|k| {
                    let x = target.body.position[k] - origin[k];
                    x < d[k].min(0.) - r || x > d[k].max(0.) + r
                }) {
                    continue;
                }
                if let Some((fraction, normal)) = arc::cast(&probe, target, d)? {
                    if best.is_none_or(|h| fraction < h.fraction) {
                        best = Some(Hit {
                            fraction,
                            normal,
                            id: j,
                            triangle: None,
                        });
                    }
                }
            }
            if let Some(hit) = &mut best {
                hit.fraction = (hit.fraction - command.skin / -dot(&d, &hit.normal)).max(0.);
            }
            Ok(best)
        };
        let motion = command.advance(body.position, vertical_speed, cast)?;
        if !length(motion.position).is_finite() || !motion.vertical_speed.is_finite() {
            return Err("Invalid walking pose");
        }
        self.bodies[id].body.position = motion.position;
        Ok(motion)
    }
}
