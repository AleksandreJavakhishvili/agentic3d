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

#[derive(Deserialize, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub(super) struct Settings {
    speed: f64,
    #[serde(default = "response")]
    response: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Axes {
    pub ticks: u64,
    x: f64,
    y: f64,
    #[serde(default)]
    pub action: bool,
}
impl Axes {
    pub fn axes(&self) -> Result<[f64; 2], &'static str> {
        if !(1..=600).contains(&self.ticks) || self.x.abs() > 1. || self.y.abs() > 1. {
            return Err("Expected axes in [-1,1] and 1..600 ticks per run");
        }
        Ok([self.x, self.y])
    }
}

pub(crate) fn recording(args: &Value) -> Result<Option<Recording>, String> {
    args.get("control")
        .map(|v| serde_json::from_value(v.clone()).map_err(|e| format!("Invalid control: {e}")))
        .transpose()
}

pub(super) struct Driver {
    id: usize,
    controller: Controller,
    previous: Option<[f64; 2]>,
}
pub(super) struct Playback {
    driver: Driver,
    axes: std::vec::IntoIter<[f64; 2]>,
}

impl Settings {
    pub fn bind(self, id: usize, world: &World) -> Result<Driver, &'static str> {
        let mass = world
            .body(id)
            .and_then(|b| b.mass)
            .ok_or("Expected dynamic control target")?;
        if !(self.speed > 0. && self.speed <= 10000. && self.response > 0. && self.response <= 60.)
        {
            return Err("Invalid speed or response");
        }
        Ok(Driver {
            id,
            controller: Controller {
                speed: self.speed,
                response: self.response,
                mass,
            },
            previous: None,
        })
    }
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
        let driver = Settings {
            speed: self.speed,
            response: self.response,
        }
        .bind(id, world)?;
        let mut axes = Vec::with_capacity(steps as usize);
        for input in self.inputs {
            let xy = input.axes()?;
            if input.action || axes.len() as u64 + input.ticks > steps {
                return Err("Expected directional axes only, total equal to steps");
            }
            axes.resize(axes.len() + input.ticks as usize, xy);
        }
        if axes.len() as u64 != steps {
            return Err("Control duration must equal steps");
        }
        Ok(Playback {
            driver,
            axes: axes.into_iter(),
        })
    }
}

impl Driver {
    pub fn reset(&mut self, id: usize) {
        if self.id == id {
            self.previous = None;
        }
    }

    pub fn apply(
        &mut self,
        world: &mut World,
        dt: f64,
        axes: [f64; 2],
    ) -> Result<(), &'static str> {
        let body = world.body(self.id).ok_or("Unknown control target")?;
        let [x, y, _] = body.position;
        let velocity = self
            .previous
            .replace([x, y])
            .map_or([body.velocity[0], body.velocity[1]], |[a, b]| {
                [(x - a) / dt, (y - b) / dt]
            });
        world.impulse(self.id, self.controller.impulse(dt, axes, velocity)?, None)
    }
}
impl Playback {
    pub(super) fn apply(&mut self, world: &mut World, dt: f64) -> Result<(), &'static str> {
        self.driver
            .apply(world, dt, self.axes.next().ok_or("Control exhausted")?)
    }
}
