use super::{json, Deserialize, Run, Value};
use agentic3d_rigid::walk::Command;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Motor {
    pub mass_kg: f64,
    pub max_force_n: f64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Settings {
    #[serde(default, deserialize_with = "super::present")]
    pub motor: Option<Motor>,
    speed: f64,
    #[serde(default)]
    step_height: f64,
    #[serde(default)]
    snap_distance: f64,
    #[serde(default)]
    jump_speed: f64,
    #[serde(default = "slope")]
    max_slope: f64,
    #[serde(default)]
    flight: Flight,
}
fn slope() -> f64 {
    45.
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Flight {
    #[default]
    Ballistic,
    SemiImplicit,
}
impl Settings {
    pub fn valid(&self) -> bool {
        self.speed > 0.
            && (0. ..=89.).contains(&self.max_slope)
            && [
                self.speed,
                self.step_height,
                self.snap_distance,
                self.jump_speed,
            ]
            .iter()
            .all(|v| (0. ..=1e6).contains(v))
    }
}
struct Push {
    source: usize,
    first: u8,
    last: u8,
    distance: f64,
    delta: [f64; 3],
}
#[derive(Default)]
pub(crate) struct State {
    pushes: Vec<Push>,
    speed: f64,
    ground: Option<usize>,
    triangle: Option<usize>,
    stepped: bool,
    blocked: bool,
}
impl Run<'_> {
    pub(super) fn walk_interval(&mut self, index: u64) -> Result<(), &'static str> {
        let local = (index % self.substeps()) as u8;
        if self.timeline.is_none() {
            return self.segment(local, true, self.h, &[]);
        }
        let start = index as f64 * self.h;
        let end = (index + 1) as f64 * self.h;
        let mut a = start;
        for b in self.timeline.as_ref().unwrap().segments(start, end)? {
            let paths = self.timeline.as_ref().unwrap().paths(a, b)?;
            self.segment(
                local,
                a == start,
                self.h * ((b - a) / (end - start)),
                &paths,
            )?;
            for path in paths {
                self.world
                    .move_platform(path.id, *path.poses.last().ok_or("Missing platform pose")?)?;
            }
            a = b;
        }
        Ok(())
    }
    pub(super) fn segment(
        &mut self,
        local: u8,
        first: bool,
        dt: f64,
        paths: &[agentic3d_rigid::world::PlatformPath],
    ) -> Result<(), &'static str> {
        if local == 0 && first {
            self.transitions.clear();
        }
        for (&id, state) in &mut self.walkers {
            if local == 0 && first {
                state.pushes.clear();
                state.stepped = false;
                state.blocked = false;
            }
            if !self.world.is_enabled(id) {
                continue;
            }
            let spec = &self.config.bodies[self.names[id]].walk.as_ref().unwrap().0;
            let skin = self
                .world
                .body(id)
                .unwrap()
                .half
                .into_iter()
                .fold(f64::INFINITY, f64::min)
                * 1e-4;
            let (_, axes, jump) = self
                .walk_input
                .filter(|(actor, _, _)| *actor == id)
                .unwrap_or((id, [0.; 2], false));
            let command = Command {
                dt,
                gravity: self.config.gravity[2],
                skin,
                min_up: spec.max_slope.to_radians().cos(),
                speed: spec.speed,
                step_height: spec.step_height,
                snap: spec.snap_distance,
                jump_speed: spec.jump_speed,
                ballistic: matches!(spec.flight, Flight::Ballistic),
                axes,
                jump: jump && local == 0 && first,
            };
            let before = state.contact();
            let motion = self
                .world
                .walk_with_platforms(id, &command, state.speed, paths)?;
            for (source, delta) in motion.pushes {
                let index = state
                    .pushes
                    .iter()
                    .position(|p| p.source == source)
                    .unwrap_or_else(|| {
                        state.pushes.push(Push {
                            source,
                            first: local + 1,
                            last: local + 1,
                            distance: 0.,
                            delta: [0.; 3],
                        });
                        state.pushes.len() - 1
                    });
                let push = &mut state.pushes[index];
                push.last = local + 1;
                push.distance += delta.iter().map(|x| x * x).sum::<f64>().sqrt();
                for (x, d) in push.delta.iter_mut().zip(delta) {
                    *x += d
                }
            }
            state.speed = motion.vertical_speed;
            state.ground = motion.support.filter(|_| motion.grounded);
            state.triangle = motion.triangle.filter(|_| motion.grounded);
            let after = state.contact();
            if before != after {
                self.transitions.push(Change {
                    actor: id,
                    before,
                    after,
                    substep: local + 1,
                });
            }
            state.stepped |= motion.stepped;
            state.blocked |= motion.blocked;
        }
        Ok(())
    }
    pub(super) fn report_characters(&self, output: &mut Value) {
        for (&id, s) in &self.walkers {
            output["characters"][self.names[id]] = json!({
                "grounded":s.ground.is_some(),"ground":s.ground.map(|i|self.names[i]),
                "verticalSpeed":s.speed,"blocked":s.blocked,"stepped":s.stepped
            });
            if let Some(velocity) = self.world.motor_velocity(id) {
                output["characters"][self.names[id]]["motorVelocityMmS"] = json!(velocity);
            }
            if !s.pushes.is_empty() {
                output["characters"][self.names[id]]["pushes"] = Value::Array(
                    s.pushes
                        .iter()
                        .map(|p| p.json(self.names[id], &self.names))
                        .collect(),
                );
            }
            if let Some(index) = s.triangle {
                output["characters"][self.names[id]]["groundTriangle"] = json!(index);
            }
        }
    }
}

type Contact = Option<(usize, Option<usize>)>;
impl State {
    // Rule actions can reset the actor before later rules and stop checks
    // observe the tick. Clear the receipts only at the next tick boundary.
    pub(super) fn reset_pose(&mut self) {
        *self = Self {
            pushes: std::mem::take(&mut self.pushes),
            ..Default::default()
        };
    }

    fn contact(&self) -> Contact {
        self.ground.map(|id| (id, self.triangle))
    }
}
pub(super) struct Change {
    actor: usize,
    before: Contact,
    after: Contact,
    substep: u8,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Watch {
    pub entity: String,
    phase: String,
    #[serde(default, deserialize_with = "super::present")]
    ground: Option<String>,
    #[serde(default, deserialize_with = "super::present")]
    triangles: Option<Vec<usize>>,
}
impl Watch {
    pub fn validate(&self, run: &Run) -> Result<(), String> {
        if !matches!(self.phase.as_str(), "begin" | "end")
            || !run
                .config
                .bodies
                .get(&self.entity)
                .is_some_and(|b| b.walk.is_some())
        {
            return Err("Expected walking character and support phase begin or end".into());
        }
        if let Some(name) = &self.ground {
            if name == &self.entity || !run.config.bodies.get(name).is_some_and(|b| !b.sensor) {
                return Err("Expected a different solid ground body".into());
            }
        }
        if let Some(faces) = &self.triangles {
            let count = run
                .names
                .iter()
                .position(|&n| self.ground.as_deref() == Some(n))
                .and_then(|id| run.world.walk_triangle_count(id))
                .ok_or("Support triangles require a mesh ground")?;
            if !(1..=256).contains(&faces.len()) || faces.iter().any(|&f| f >= count) {
                return Err("Expected 1 to 256 valid ground triangles".into());
            }
        }
        Ok(())
    }
    pub fn hit(&self, run: &Run) -> Option<Value> {
        let inside = |contact: Contact| {
            contact.is_some_and(|(id, face)| {
                self.ground.as_ref().is_none_or(|n| n == run.names[id])
                    && self
                        .triangles
                        .as_ref()
                        .is_none_or(|list| face.is_some_and(|f| list.contains(&f)))
            })
        };
        let begin = self.phase == "begin";
        let change = run.transitions.iter().find(|c| {
            run.names[c.actor] == self.entity
                && inside(c.before) != begin
                && inside(c.after) == begin
        })?;
        let (ground, face) = if begin { change.after } else { change.before }?;
        let mut hit = json!({"entity":self.entity,"phase":self.phase,"ground":run.names[ground],"substep":change.substep});
        if let Some(f) = face {
            hit["triangle"] = json!(f);
        }
        Some(hit)
    }
}

impl Push {
    fn json(&self, entity: &str, names: &[&str]) -> Value {
        json!({"entity":entity,"source":names[self.source],
               "firstSubstep":self.first,"lastSubstep":self.last,
               "distanceMm":self.distance,"deltaMm":self.delta})
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct PushWatch {
    pub entity: String,
    #[serde(default, deserialize_with = "super::present")]
    source: Option<String>,
    #[serde(default)]
    min_distance_mm: f64,
}
impl PushWatch {
    pub fn validate(&self, run: &Run) -> Result<(), String> {
        let bodies = &run.config.bodies;
        if !bodies.get(&self.entity).is_some_and(|b| b.walk.is_some()) {
            return Err(format!("Expected walking character {}", self.entity));
        }
        if let Some(name) = &self.source {
            if !bodies
                .get(name)
                .is_some_and(|b| b.kind == "kinematic" && !b.sensor && b.walk.is_none())
            {
                return Err(format!("Expected animated solid {name}"));
            }
        }
        if !self.min_distance_mm.is_finite() || self.min_distance_mm < 0. {
            return Err("Expected nonnegative minDistanceMm".into());
        }
        Ok(())
    }
    pub fn hit(&self, run: &Run) -> Option<Value> {
        let (_, state) = run
            .walkers
            .iter()
            .find(|(id, _)| run.names[**id] == self.entity)?;
        let push = state.pushes.iter().find(|p| {
            p.distance >= self.min_distance_mm
                && self
                    .source
                    .as_deref()
                    .is_none_or(|name| name == run.names[p.source])
        })?;
        Some(push.json(&self.entity, &run.names))
    }
}
