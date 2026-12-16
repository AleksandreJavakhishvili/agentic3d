use super::{json, Deserialize, Run, Value};
use agentic3d_rigid::walk::Command;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Settings {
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
#[derive(Default)]
pub(crate) struct State {
    speed: f64,
    ground: Option<usize>,
    stepped: bool,
    blocked: bool,
}
impl Run<'_> {
    pub(crate) fn walk_interval(&mut self, local: u8) -> Result<(), &'static str> {
        for (&id, state) in &mut self.walkers {
            if local == 0 {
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
                dt: self.h,
                gravity: self.config.gravity[2],
                skin,
                min_up: spec.max_slope.to_radians().cos(),
                speed: spec.speed,
                step_height: spec.step_height,
                snap: spec.snap_distance,
                jump_speed: spec.jump_speed,
                ballistic: matches!(spec.flight, Flight::Ballistic),
                axes,
                jump: jump && local == 0,
            };
            let motion = self.world.walk(id, &command, state.speed)?;
            state.speed = motion.vertical_speed;
            state.ground = motion.support.filter(|_| motion.grounded);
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
        }
    }
}
