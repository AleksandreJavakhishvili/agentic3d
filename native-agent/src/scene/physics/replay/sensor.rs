//! Relative motion of a body center through a sphere attached to any scene part.
use super::{present, BTreeMap, Deserialize, Vector};
use crate::scene::dot;
use crate::scene::{world_pose, Pose, Scene};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Sensor {
    pub radius: f64,
    #[serde(default, deserialize_with = "present")]
    pub watch: Option<String>,
}

pub(super) struct Watch<'a> {
    pub actor: &'a str,
    pub entered: bool,
    pub exited: bool,
    radius_sq: f64,
    inside: bool,
    previous: Option<Vector>,
}

impl<'a> Watch<'a> {
    pub fn new(actor: &'a str, radius: f64) -> Self {
        Self {
            actor,
            radius_sq: radius * radius,
            previous: None,
            inside: false,
            entered: false,
            exited: false,
        }
    }

    // A teleport changes the start of the next segment, not the entry state.
    pub fn rebase(&mut self) {
        self.previous = None;
    }
    pub fn sample(
        &mut self,
        name: &'a str,
        scene: &'a Scene,
        disabled: &indexmap::IndexSet<&str>,
        poses: &mut BTreeMap<&'a str, Option<Pose>>,
    ) -> Result<(), String> {
        let center = world_pose(name, &scene.parts, poses)?.origin;
        let actor = world_pose(self.actor, &scene.parts, poses)?.origin;
        let end = std::array::from_fn(|k| actor[k] - center[k]);
        let Some(start) = self.previous.replace(end) else {
            return Ok(());
        };
        let visible = !disabled.contains(name) && !disabled.contains(self.actor);
        let hit = visible && dot(end, end) <= self.radius_sq;
        self.entered = hit && !self.inside;
        self.exited = !hit && self.inside;
        if visible && !hit && !self.inside {
            // The closest point can be inside even when both endpoints are outside.
            let delta = std::array::from_fn(|k| end[k] - start[k]);
            let length_sq = dot(delta, delta);
            let projection = -dot(start, delta);
            if projection > 0. && projection < length_sq {
                let closest =
                    std::array::from_fn(|k| start[k] + delta[k] * (projection / length_sq));
                if dot(closest, closest) <= self.radius_sq {
                    self.entered = true;
                    self.exited = true;
                }
            }
        }
        self.inside = hit;
        Ok(())
    }
}
