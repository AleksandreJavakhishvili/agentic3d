use super::{Deserialize, Value, World};
use agentic3d_rigid::controller::Controller;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Recording {
    target: String,
    speed: f64,
    #[serde(default = "response")]
    response: f64,
    inputs: Vec<Axes>,
}
fn response() -> f64 {
    10.
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Axes {
    ticks: u64,
    x: f64,
    y: f64,
    #[serde(default)]
    action: bool,
}

pub(crate) fn recording(args: &Value) -> Result<Option<Recording>, String> {
    args.get("control")
        .map(|v| serde_json::from_value(v.clone()).map_err(|e| format!("Invalid control: {e}")))
        .transpose()
}

pub(super) struct Playback {
    id: usize,
    controller: Controller,
    initial: [f64; 2],
    previous: Option<[f64; 2]>,
    axes: std::vec::IntoIter<[f64; 2]>,
}

impl Recording {
    pub(super) fn bind(
        self,
        names: &[&str],
        world: &World,
        steps: u64,
    ) -> Result<Playback, &'static str> {
        let id = names
            .iter()
            .position(|name| *name == self.target)
            .ok_or("Unknown control target")?;
        let body = world.bodies().nth(id).unwrap();
        let mass = body.mass.ok_or("Expected dynamic control target")?;
        if !(self.speed > 0. && self.speed <= 10000. && self.response > 0. && self.response <= 60.)
        {
            return Err("Invalid speed or response");
        }
        let mut axes = Vec::with_capacity(steps as usize);
        for input in self.inputs {
            if input.action
                || !(1..=600).contains(&input.ticks)
                || input.x.abs() > 1.
                || input.y.abs() > 1.
                || axes.len() as u64 + input.ticks > steps
            {
                return Err(
                    "Expected directional axes only, 1..600 ticks per run, total equal to steps",
                );
            }
            axes.resize(axes.len() + input.ticks as usize, [input.x, input.y]);
        }
        if axes.len() as u64 != steps {
            return Err("Control duration must equal steps");
        }
        Ok(Playback {
            id,
            controller: Controller {
                speed: self.speed,
                response: self.response,
                mass,
            },
            initial: [body.velocity[0], body.velocity[1]],
            previous: None,
            axes: axes.into_iter(),
        })
    }
}

impl Playback {
    pub(super) fn apply(&mut self, world: &mut World, dt: f64) -> Result<(), &'static str> {
        let [x, y, _] = world.bodies().nth(self.id).unwrap().position;
        let velocity = self
            .previous
            .replace([x, y])
            .map_or(self.initial, |[a, b]| [(x - a) / dt, (y - b) / dt]);
        let axes = self.axes.next().ok_or("Control exhausted")?;
        world.impulse(self.id, self.controller.impulse(dt, axes, velocity)?, None)
    }
}
