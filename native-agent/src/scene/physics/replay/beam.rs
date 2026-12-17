//! Bind finite static beams once. Sample relative to each solver interval,
//! so a reset between ticks never sweeps across the intervening space.
use super::{BTreeMap, Deserialize, Run, Vector};
use crate::scene::{world_pose, Scene, Shape};
use agentic3d_rigid::world::{Shape as Collider, World};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, untagged)]
pub(super) enum Query {
    Part {
        part: String,
        axis: String,
    },
    World {
        origin: Vector,
        direction: Vector,
        #[serde(rename = "maxDistance")]
        distance: f64,
    },
}

pub(super) struct Beam<'a> {
    index: usize,
    source: Option<&'a str>,
    id: usize,
    radius: f64,
    a: Vector,
    b: Vector,
    previous: Vector,
    active: bool,
}

impl<'a> Beam<'a> {
    pub fn bind(
        index: usize,
        query: &'a Query,
        target: &str,
        scene: &Scene,
        run: &Run,
        ids: &BTreeMap<&str, usize>,
    ) -> Result<Self, String> {
        let id = *ids.get(target).ok_or("Unknown beam target")?;
        let body = run.world.body(id).unwrap();
        if !matches!(body.shape, Collider::Sphere) || run.config.bodies[target].sensor {
            return Err("Native beam target must be a solid sphere".into());
        }
        let (source, a, b) = match query {
            Query::World {
                origin,
                direction,
                distance,
            } => {
                let length = direction[0].hypot(direction[1]).hypot(direction[2]);
                if !length.is_finite() || length == 0. || *distance <= 0. || *distance > 1e9 {
                    return Err("Invalid beam direction or length".into());
                }
                (
                    None,
                    *origin,
                    std::array::from_fn(|i| origin[i] + direction[i] / length * distance),
                )
            }
            Query::Part { part, axis } => {
                let axis = match axis.as_str() {
                    "x" => 0,
                    "y" => 1,
                    "z" => 2,
                    _ => return Err("Invalid beam axis".into()),
                };
                let pose = world_pose(part, &scene.parts, &mut BTreeMap::new())?;
                let visual = &scene.parts[part];
                if !matches!(visual.shape, Shape::Box | Shape::Sphere | Shape::Cylinder) {
                    return Err("Native beam requires a box, sphere or cylinder visual".into());
                }
                let mut ancestor = Some(part.as_str());
                while let Some(name) = ancestor {
                    if ids.contains_key(name)
                        || scene.animation.as_ref().is_some_and(|clip| {
                            clip.0
                                .tracks
                                .iter()
                                .any(|track| track.target.starts_with(&format!("parts.{name}.")))
                        })
                    {
                        return Err("Native beam requires a static visual".into());
                    }
                    ancestor = scene.parts[name].parent.as_deref();
                }
                let endpoint = |sign: f64| {
                    std::array::from_fn(|i| {
                        pose.origin[i] + sign * pose.axes[axis][i] * visual.dimensions[axis] * 0.5
                    })
                };
                (Some(part.as_str()), endpoint(-1.), endpoint(1.))
            }
        };
        Ok(Self {
            index,
            source,
            id,
            radius: body.half[0],
            a,
            b,
            previous: body.position,
            active: false,
        })
    }

    pub fn begin(&mut self, world: &World, disabled: &indexmap::IndexSet<&str>) {
        self.active =
            world.is_enabled(self.id) && !self.source.is_some_and(|name| disabled.contains(name));
        self.previous = world.body(self.id).unwrap().position;
    }

    pub fn sample(&mut self, world: &World, hits: &mut [bool; 256]) {
        if !self.active {
            return;
        }
        let end = world.body(self.id).unwrap().position;
        if agentic3d_rigid::beam::sphere_enters(self.previous, end, self.radius, self.a, self.b) {
            hits[self.index] = true;
            self.active = false;
        }
        self.previous = end;
    }
}
