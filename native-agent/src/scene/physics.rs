use super::{
    json, parse, present, quaternion, records, Names, Object, Scene, Shape, Value, Vector,
};
use agentic3d_rigid::world::{Body, Shape as Collider, World};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Timing {
    Entry,
}

fn dt() -> f64 {
    1. / 120.
}
fn gravity() -> Vector {
    [0., 0., -9810.]
}
fn one() -> u8 {
    1
}
fn friction() -> f64 {
    0.5
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Config {
    backend: String,
    #[serde(default, rename = "contactTiming", deserialize_with = "present")]
    timing: Option<Timing>,
    #[serde(default = "gravity")]
    gravity: Vector,
    #[serde(default = "dt")]
    dt: f64,
    #[serde(default = "one")]
    substeps: u8,
    #[serde(deserialize_with = "records")]
    bodies: Names<Spec>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Spec {
    #[serde(rename = "type")]
    kind: String,
    shape: Shape,
    #[serde(default = "friction")]
    friction: f64,
    #[serde(default)]
    restitution: f64,
    #[serde(default, deserialize_with = "present")]
    ccd: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    velocity: Option<Vector>,
    #[serde(default, deserialize_with = "present")]
    angular_velocity: Option<Vector>,
    #[serde(default, deserialize_with = "present")]
    mass: Option<f64>,
}

impl Config {
    pub(super) fn world<'a>(&'a self, scene: &Scene) -> Result<(Vec<&'a str>, World), String> {
        if self.backend != "native" || scene.generator != "assembly" || scene.animation.is_some() {
            return Err(
                "Standalone physics requires backend native and an unanimated assembly".into(),
            );
        }
        if !(0.001..=1. / 30.).contains(&self.dt) || !(1..=8).contains(&self.substeps) {
            return Err("Expected dt in [0.001, 1/30] and 1..8 substeps".into());
        }
        let mut names = Vec::new();
        let mut bodies = Vec::new();
        for kind in ["fixed", "dynamic"] {
            for (name, spec) in &self.bodies {
                if spec.kind != kind {
                    continue;
                }
                let part = scene
                    .parts
                    .get(name)
                    .ok_or_else(|| format!("Unknown physics part {name}"))?;
                if part.parent.is_some() || part.shape != spec.shape {
                    return Err(format!("Expected matching root primitive for {name}"));
                }
                let shape = match spec.shape {
                    Shape::Box => Collider::Box,
                    Shape::Cylinder => Collider::Cylinder,
                    Shape::Sphere => Collider::Sphere,
                    _ => return Err(format!("Unsupported collider for {name}")),
                };
                let mass = if kind == "dynamic" {
                    Some(spec.mass.unwrap_or(1.))
                } else {
                    if spec.mass.is_some()
                        || spec.ccd.is_some()
                        || spec.velocity.is_some()
                        || spec.angular_velocity.is_some()
                    {
                        return Err(format!("Fixed body {name} has dynamic fields"));
                    }
                    None
                };
                bodies.push(Body {
                    shape,
                    ccd: mass.is_some() && spec.ccd.unwrap_or(true),
                    mass,
                    half: part.dimensions.map(|v| 0.5 * v),
                    position: part.position,
                    orientation: quaternion(part.rotation),
                    velocity: spec.velocity.unwrap_or_default(),
                    spin: spec.angular_velocity.unwrap_or_default(),
                    friction: spec.friction,
                    restitution: spec.restitution,
                });
                names.push(name.as_str());
            }
        }
        if bodies.len() != self.bodies.len() {
            return Err("Expected fixed or dynamic body".into());
        }
        Ok((
            names,
            World::with_timing(bodies, self.gravity, self.timing.is_some())?,
        ))
    }
}

// XYZ Euler angles for a temporary scene patch. Motion samples keep the
// quaternion so an agent can compare orientations across angle wraps.
fn angles([x, y, z, w]: [f64; 4]) -> Vector {
    let sy = 2. * (x * z + y * w);
    let (rx, rz) = if sy.abs() < 1. - 1e-12 {
        (
            (2. * (x * w - y * z)).atan2(1. - 2. * (x * x + y * y)),
            (2. * (z * w - x * y)).atan2(1. - 2. * (y * y + z * z)),
        )
    } else {
        ((2. * (y * z + x * w)).atan2(1. - 2. * (x * x + z * z)), 0.)
    };
    [rx, sy.clamp(-1., 1.).asin(), rz].map(f64::to_degrees)
}

pub(super) fn budget(world: &World, n: usize) -> Result<(), &'static str> {
    if world.stats.substeps * n * n > 20_000_000 {
        return Err("Adaptive simulation work budget exceeded");
    }
    Ok(())
}

pub(super) struct Run<'a> {
    pub names: Vec<&'a str>,
    pub world: World,
    config: &'a Config,
    pub h: f64,
}
impl<'a> Run<'a> {
    pub fn new(scene: &'a Scene, steps: u64) -> Result<Self, String> {
        let Object(config) = scene.physics.as_ref().ok_or("Missing physics settings")?;
        let (names, world) = config.world(scene)?;
        let n = names.len() as u64;
        if !(1..=10000).contains(&steps) || n * n * steps * u64::from(config.substeps) > 20_000_000
        {
            return Err("Simulation budget exceeded. Reduce bodies or steps.".into());
        }
        Ok(Self {
            names,
            world,
            config,
            h: config.dt / f64::from(config.substeps),
        })
    }
    pub fn substeps(&self) -> u64 {
        u64::from(self.config.substeps)
    }
}

pub(crate) fn simulate(
    revision: i64,
    source: &Value,
    steps: u64,
    stride: u64,
) -> Result<Value, String> {
    if !(1..=10000).contains(&steps) || !(1..=10000).contains(&stride) {
        return Err("Expected steps and stride in 1..10000".into());
    }
    let scene = parse(&source.to_string())?;
    let Run {
        names,
        mut world,
        config,
        h,
    } = Run::new(&scene, steps)?;
    if names.len() as u64 * (1 + steps.div_ceil(stride)) > 10000 {
        return Err("Simulation sample budget exceeded. Increase stride.".into());
    }
    let mut frames = Vec::new();
    let mut contacts = BTreeSet::new();
    let mut spans: Vec<([&str; 2], u64, u64)> = Vec::new();
    let mut latest = BTreeMap::<[&str; 2], usize>::new();
    let mut pairs = 0;

    for tick in 0..=steps {
        contacts.clear();
        if tick > 0 {
            for _ in 0..config.substeps {
                world.step_observed(h, |w, _| budget(w, names.len()))?;
                for (a, b) in world.contacts() {
                    let mut pair = [names[a], names[b]];
                    pair.sort();
                    contacts.insert(pair);
                }
            }
        }
        // Track contiguous contact ticks independently of pose decimation.
        for &pair in &contacts {
            if let Some(&index) = latest.get(&pair) {
                if spans[index].2 + 1 == tick {
                    spans[index].2 = tick;
                    continue;
                }
            }
            if spans.len() >= 20000 {
                return Err("Contact interval budget exceeded. Reduce steps.".into());
            }
            latest.insert(pair, spans.len());
            spans.push((pair, tick, tick));
        }
        if tick % stride != 0 && tick != steps {
            continue;
        }
        pairs += contacts.len();
        if pairs > 20000 {
            return Err("Contact output budget exceeded. Increase stride.".into());
        }
        let mut motion = json!({});
        for (&name, b) in names.iter().zip(world.bodies()) {
            motion[name] = json!({"centerMm":b.position,"orientation":b.orientation,"velocityMmS":b.velocity,"spinRadS":b.spin});
        }
        frames.push(
            json!({"step":tick,"time":tick as f64*config.dt,"motion":motion,"contacts":contacts}),
        );
    }
    let mut parts = json!({});
    for (&name, b) in names.iter().zip(world.bodies()) {
        if b.mass.is_some() {
            parts[name] = json!({"position":b.position,"rotation":angles(b.orientation)});
        }
    }
    let spans: Vec<_> = spans
        .into_iter()
        .map(|(pair, start, end)| json!({"pair":pair,"firstStep":start,"lastStep":end}))
        .collect();
    // A simulated body may leave the scene coordinate domain. Preserve the
    // motion evidence without suggesting an invalid authoring command.
    let patch = world
        .bodies()
        .all(|b| super::coordinates(b.position))
        .then(|| json!({"parts":parts,"physics":null}));
    let d = &world.stats;
    Ok(
        json!({"revision":revision,"backend":"native","steps":steps,"dt":config.dt,"substeps":config.substeps,"frames":frames,"contactSpans":spans,
      "changes":patch,
      "diagnostics":{"substeps":d.substeps,"sphereSplits":d.sphere_splits,"velocityPasses":d.passes,"velocityLimitHits":d.limit_hits,"normalBlocks":d.normal_blocks,"frictionBlocks":d.friction_blocks,"frictionBudgetHits":d.budget_hits}}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    const TRAY: &str = include_str!("../../../examples/native-tray.json");
    #[test]
    fn unsupported_or_ambiguous_settings_are_rejected() {
        for (path, value) in [
            ("/physics/backend", json!("rapier")),
            ("/physics/bodies/marble/shape", json!("box")),
            ("/physics/bodies/tray/type", json!("kinematic")),
            ("/physics/bodies/marble/ccd", json!("unknown")),
            ("/physics/bodies/marble/mass", json!(0)),
            ("/physics/substeps", json!(9)),
        ] {
            let mut scene: Value = serde_json::from_str(TRAY).unwrap();
            *scene.pointer_mut(path).unwrap() = value;
            assert!(simulate(1, &scene, 1, 1).is_err(), "{path}");
        }
        let mut scene: Value = serde_json::from_str(TRAY).unwrap();
        scene["physics"]["bodies"]["marble"]
            .as_object_mut()
            .unwrap()
            .remove("ccd");
        assert!(simulate(1, &scene, 1, 1).is_ok());
    }
    #[test]
    fn continuous_hit_includes_the_rebound_within_one_tick() {
        let mut scene: Value = serde_json::from_str(TRAY).unwrap();
        scene["physics"]["gravity"] = json!([0, 0, 0]);
        scene["physics"]["contactTiming"] = json!("entry");
        scene["physics"]["substeps"] = json!(1);
        scene["parts"]["marble"]["position"] = json!([-40, 0, 10]);
        let bodies = &mut scene["physics"]["bodies"];
        bodies["stop"]["restitution"] = json!(1);
        bodies["marble"]["velocity"] = json!([18000, 0, 0]);
        bodies["marble"]["restitution"] = json!(1);
        let discrete = simulate(1, &scene, 1, 1).unwrap();
        assert!(discrete["contactSpans"].as_array().unwrap().is_empty());
        scene["physics"]["bodies"]["marble"]["ccd"] = json!(true);
        let hit = simulate(1, &scene, 1, 1).unwrap();
        let end = &hit["frames"][1]["motion"]["marble"];
        assert_eq!(hit["diagnostics"]["sphereSplits"], 1);
        assert_eq!(hit["contactSpans"][0]["pair"], json!(["marble", "stop"]));
        assert!((end["centerMm"][0].as_f64().unwrap() + 14.).abs() < 1e-9);
        assert_eq!(end["velocityMmS"][0], -18000.);
        scene["physics"]["bodies"]["marble"]["velocity"] = json!([500000, 0, 0]);
        assert!(simulate(1, &scene, 1, 1).unwrap_err().contains("512"));
        scene["parts"]["marble"]["shape"] = json!("box");
        scene["physics"]["bodies"]["marble"]["shape"] = json!("box");
        assert!(simulate(1, &scene, 1, 1).unwrap_err().contains("spherical"));
    }
    #[test]
    fn out_of_bounds_motion_preserves_samples_without_a_render_patch() {
        let mut scene: Value = serde_json::from_str(TRAY).unwrap();
        scene["physics"]["bodies"]["marble"]["velocity"] = json!([0, 0, 20000]);
        let result = simulate(1, &scene, 120, 120).unwrap();
        assert!(result["changes"].is_null());
        assert!(
            result["frames"][1]["motion"]["marble"]["centerMm"][2]
                .as_f64()
                .unwrap()
                > 10000.
        );
    }
    #[test]
    fn final_pose_preserves_rotation_at_both_euler_singularities() {
        for pitch in [-90., -30., 0., 40., 90.] {
            let q = quaternion([35., pitch, -65.]);
            let restored = quaternion(angles(q));
            let dot: f64 = q.iter().zip(restored).map(|(a, b)| a * b).sum();
            assert!((dot.abs() - 1.).abs() < 1e-12);
        }
    }
}
