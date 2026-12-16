//! Camera anchors advance at simulation frequency, even when display frames are skipped.
use super::super::{body_poses, Run};
use super::{present, Deserialize, Object, Vector};
use crate::scene::{world_pose, Scene};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bounds {
    min: Vector,
    max: Vector,
}

fn xy() -> String {
    "xy".into()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Follow {
    #[serde(default, deserialize_with = "present")]
    entity: Option<String>,
    #[serde(default = "xy")]
    axes: String,
    #[serde(default)]
    offset: Vector,
    #[serde(default)]
    dead_zone: Vector,
    #[serde(default)]
    half_life: f64,
    #[serde(default, deserialize_with = "present")]
    bounds: Option<Object<Bounds>>,
}

pub(super) struct Tracker<'a> {
    config: &'a Follow,
    entity: &'a str,
    pub root: &'a str,
    alpha: f64,
    anchor: Vector,
    pub delta: Vector,
}

impl Follow {
    pub fn bind<'a>(
        &'a self,
        scene: &'a Scene,
        player: &'a str,
        run: &Run<'a>,
    ) -> Result<Tracker<'a>, String> {
        let entity = self.entity.as_deref().unwrap_or(player);
        if !matches!(
            self.axes.as_str(),
            "x" | "y" | "z" | "xy" | "xz" | "yz" | "xyz"
        ) || !(0.0..=60.).contains(&self.half_life)
            || self.offset.iter().any(|x| x.abs() > 10000.)
            || self.dead_zone.iter().any(|x| !(0.0..=10000.).contains(x))
            || self.bounds.as_ref().is_some_and(|Object(b)| {
                (0..3).any(|i| b.min[i] < -10000. || b.max[i] > 10000. || b.min[i] > b.max[i])
            })
        {
            return Err("Invalid camera follow settings".into());
        }
        let mut tracker = Tracker {
            config: self,
            entity,
            root: entity,
            alpha: if self.half_life == 0. {
                1.
            } else {
                -(-std::f64::consts::LN_2 * run.config.dt / self.half_life).exp_m1()
            },
            anchor: scene.camera.0.target,
            delta: [0.; 3],
        };
        tracker.advance(scene, run, true)?;
        // world_pose has already checked this chain for missing parts and cycles.
        while let Some(parent) = scene.parts[tracker.root].parent.as_deref() {
            tracker.root = parent;
        }
        Ok(tracker)
    }
}

impl<'a> Tracker<'a> {
    pub fn advance(&mut self, scene: &'a Scene, run: &Run<'a>, snap: bool) -> Result<(), String> {
        let c = &scene.camera.0;
        let mut poses = body_poses(&run.names, &run.world);
        let position = world_pose(self.entity, &scene.parts, &mut poses)?.origin;
        for (i, axis) in "xyz".chars().enumerate() {
            if !self.config.axes.contains(axis) {
                continue;
            }
            let desired = position[i] + self.config.offset[i];
            let radius = self.config.dead_zone[i];
            let mut goal = if snap {
                desired
            } else {
                self.anchor[i].clamp(desired - radius, desired + radius)
            };
            if let Some(Object(b)) = &self.config.bounds {
                goal = goal.clamp(b.min[i], b.max[i]);
            }
            self.anchor[i] = if snap {
                goal
            } else {
                self.anchor[i] + self.alpha * (goal - self.anchor[i])
            };
            // Translate both endpoints equally, including near scene coordinate limits.
            self.delta[i] = (self.anchor[i] - c.target[i]).clamp(
                -10000. - c.eye[i].min(c.target[i]),
                10000. - c.eye[i].max(c.target[i]),
            );
        }
        Ok(())
    }
    pub fn translate(&self, point: Vector) -> Vector {
        std::array::from_fn(|i| point[i] + self.delta[i])
    }
}
