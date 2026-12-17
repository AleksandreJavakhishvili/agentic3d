use super::{
    json, present, BTreeMap, BTreeSet, Config, Deserialize, Load, Object, Pose, Scene, Value,
    Vector, World,
};
use agentic3d_rigid::world::{
    ray,
    vehicle::{solve, Contact},
};

fn grip() -> f64 {
    1.
}
fn steering() -> f64 {
    30.
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Settings {
    wheels: Vec<Object<Wheel>>,
    radius: f64,
    rest_length: f64,
    stiffness: f64,
    damping: f64,
    drive_n: f64,
    brake_n: f64,
    #[serde(default = "grip")]
    grip: f64,
    #[serde(default = "steering")]
    max_steer: f64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wheel {
    mount: Vector,
    #[serde(default)]
    driven: bool,
    #[serde(default)]
    steer: bool,
    #[serde(default, deserialize_with = "present")]
    visual: Option<String>,
}

impl Settings {
    pub(super) fn validate(
        &self,
        name: &str,
        scene: &Scene,
        config: &Config,
    ) -> Result<(), String> {
        let body = &config.bodies[name];
        if body.kind != "dynamic"
            || body.sensor
            || !(1..=16).contains(&self.wheels.len())
            || [self.radius, self.rest_length]
                .iter()
                .any(|&x| x <= 0. || x > 1e6)
            || self.stiffness <= 0.
            || [
                self.stiffness,
                self.grip,
                self.damping,
                self.drive_n,
                self.brake_n,
            ]
            .iter()
            .any(|x| !(0.0..=1e9).contains(x))
            || !(0.0..=85.).contains(&self.max_steer)
            || (self.drive_n > 0. && !self.wheels.iter().any(|w| w.0.driven))
        {
            return Err(format!("Invalid vehicle on {name}"));
        }
        let mut seen = BTreeSet::new();
        for Object(w) in &self.wheels {
            let Some(id) = &w.visual else { continue };
            let p = scene.parts.get(id).ok_or("Unknown wheel visual")?;
            let mut axle = w.mount;
            axle[2] -= self.rest_length;
            if !seen.insert(id)
                || p.parent.as_deref() != Some(name)
                || config.bodies.contains_key(id)
                || p.position
                    .iter()
                    .zip(axle)
                    .any(|(x, y)| (x - y).abs() > 1e-5)
                || scene.animation.as_ref().is_some_and(|clip| {
                    clip.0
                        .tracks
                        .iter()
                        .any(|t| t.target.starts_with(&format!("parts.{id}.")))
                })
            {
                return Err(format!(
                    "Expected unique untracked chassis child at unloaded axle for {id}"
                ));
            }
        }
        Ok(())
    }
}

struct Car<'a> {
    spec: &'a Settings,
    readings: Vec<Option<Contact>>,
    controls: [f64; 3],
    powered: usize,
}
pub(super) struct Fleet<'a> {
    scene: &'a Scene,
    cars: BTreeMap<usize, Car<'a>>,
    hits: Vec<Contact>,
    slots: Vec<usize>,
    loads: Vec<Load>,
    scratch: Vec<f64>,
}
impl<'a> Fleet<'a> {
    pub(super) fn new(
        scene: &'a Scene,
        config: &'a Config,
        names: &[&str],
        steps: u64,
    ) -> Result<Self, String> {
        let mut cars = BTreeMap::new();
        let mut count = 0;
        for (i, &name) in names.iter().enumerate() {
            if let Some(Object(spec)) = &config.bodies[name].vehicle {
                count += spec.wheels.len();
                cars.insert(
                    i,
                    Car {
                        spec,
                        controls: [0.; 3],
                        powered: spec.wheels.iter().filter(|w| w.0.driven).count(),
                        readings: vec![None; spec.wheels.len()],
                    },
                );
            }
        }
        if count as u64 * names.len() as u64 * steps * u64::from(config.substeps) > 20_000_000 {
            return Err("Vehicle query budget exceeded".into());
        }
        Ok(Self {
            scene,
            cars,
            hits: vec![],
            slots: vec![],
            loads: vec![],
            scratch: vec![],
        })
    }
    pub(super) fn drive(&mut self, id: usize, axes: [f64; 2], brake: bool) {
        if let Some(car) = self.cars.get_mut(&id) {
            car.controls = [axes[0], axes[1], if brake { 1. } else { 0. }]
        }
    }
    pub(super) fn reset(&mut self, id: usize) {
        if let Some(car) = self.cars.get_mut(&id) {
            car.readings.fill(None);
            car.controls = [0.; 3]
        }
    }
    pub(super) fn step(
        &mut self,
        world: &mut World,
        dt: f64,
        base: &[Load],
        names: &[&str],
        config: &Config,
    ) -> Result<(), &'static str> {
        if self.cars.is_empty() {
            return Ok(());
        }
        self.loads.clear();
        self.loads.extend_from_slice(base);
        self.hits.clear();
        self.slots.clear();
        for (&chassis, car) in &mut self.cars {
            if !world.is_enabled(chassis) {
                car.controls = [0.; 3];
            }
            let b = world.body(chassis).unwrap();
            let pose = Pose {
                origin: b.position,
                axes: b.axes(),
            };
            let direction = pose.axes[2].map(|x| -x);
            let s = car.spec;
            let [steer, throttle, brake] = car.controls;
            for (slot, Object(w)) in s.wheels.iter().enumerate() {
                let r = car.readings[slot].get_or_insert_with(Default::default);
                *r = Contact {
                    roll_rad: r.roll_rad,
                    steer_deg: if w.steer { steer * s.max_steer } else { 0. },
                    ground: usize::MAX,
                    ..Default::default()
                };
                let offset = pose.rotate(w.mount);
                let origin = std::array::from_fn(|i| pose.origin[i] + offset[i]);
                let hit = world
                    .bodies()
                    .enumerate()
                    .filter(|(j, _)| {
                        world.allows_pair(chassis, *j) && !config.bodies[names[*j]].sensor
                    })
                    .filter_map(|(j, g)| {
                        ray::cast(g, origin, direction, s.rest_length + s.radius).map(|h| (j, h))
                    })
                    .min_by(|a, b| {
                        a.1.distance
                            .total_cmp(&b.1.distance)
                            .then_with(|| names[a.0].cmp(names[b.0]))
                    });
                if let Some((ground, h)) = hit {
                    self.slots.push(slot);
                    self.hits.push(Contact {
                        chassis,
                        ground,
                        point: h.point,
                        normal: h.normal,
                        distance: h.distance,
                        radius: s.radius,
                        rest_length: s.rest_length,
                        stiffness: s.stiffness,
                        damping: s.damping,
                        grip: s.grip,
                        friction: config.bodies[names[ground]].friction,
                        throttle,
                        brake,
                        drive_n: s.drive_n,
                        brake_n: s.brake_n,
                        powered: if w.driven { car.powered } else { 0 },
                        wheels: s.wheels.len(),
                        ..r.clone()
                    });
                }
            }
        }
        solve(
            world,
            dt,
            &mut self.hits,
            &mut self.loads,
            &mut self.scratch,
        )?;
        for (r, &slot) in self.hits.drain(..).zip(&self.slots) {
            if r.compression_mm >= 0. {
                let id = r.chassis;
                self.cars.get_mut(&id).unwrap().readings[slot] = Some(r)
            }
        }
        world.set_loads(&self.loads)
    }
    pub(super) fn poses(&self, names: &[&str], poses: &mut BTreeMap<&'a str, Option<Pose>>) {
        for (&i, car) in &self.cars {
            let Some(parent) = poses[names[i]] else {
                continue;
            };
            for (Object(w), r) in car.spec.wheels.iter().zip(&car.readings) {
                let (Some(id), Some(r)) = (w.visual.as_deref(), r) else {
                    continue;
                };
                let p = &self.scene.parts[id];
                let mut axle = p.position;
                axle[2] += r.compression_mm;
                let pose = parent
                    .compose(Pose::from_xyz(axle, [0., 0., -r.steer_deg]))
                    .compose(Pose::from_xyz([0.; 3], [r.roll_rad.to_degrees(), 0., 0.]))
                    .compose(Pose::from_xyz([0.; 3], p.rotation));
                poses.insert(id, Some(pose));
            }
        }
    }
    pub(super) fn report(&self, names: &[&str], out: &mut Value) {
        for (&i, car) in &self.cars {
            let [steer, throttle, brake] = car.controls;
            let wheels:Vec<_>=car.readings.iter().map(|reading|{
                let r=reading.clone().unwrap_or(Contact{ground:usize::MAX,..Default::default()});
                json!({"ground":names.get(r.ground),"compressionMm":r.compression_mm,"steerDeg":r.steer_deg,"rollRad":r.roll_rad,"normalN":r.normal_n,"driveN":r.longitudinal_n,"lateralN":r.lateral_n})
            }).collect();
            out["vehicles"][names[i]] =
                json!({"steer":steer,"throttle":throttle,"brake":brake,"wheels":wheels});
        }
    }
}
