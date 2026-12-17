pub(crate) mod control;
pub(crate) mod impact;
mod platform;
pub(crate) mod replay;
mod vehicle;
mod walking;
use super::{
    json, parse, present, quaternion, records, Names, Object, Pose, Scene, Shape, Value, Vector,
};
use agentic3d_rigid::world::{Body, Load, Point, Shape as Collider, World};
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
    #[serde(default)]
    forces: Vec<Force>,
    #[serde(default)]
    impulses: Vec<Impulse>,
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
#[serde(rename_all = "lowercase")]
enum Surface {
    Mesh,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Spec {
    #[serde(default, deserialize_with = "present")]
    vehicle: Option<Object<vehicle::Settings>>,
    #[serde(default, deserialize_with = "present")]
    contact_surface: Option<Surface>,
    #[serde(default, deserialize_with = "present")]
    walk: Option<Object<walking::Settings>>,
    #[serde(default)]
    sensor: bool,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default, deserialize_with = "present")]
    layer: Option<String>,
    #[serde(default, deserialize_with = "present")]
    collides_with: Option<Vec<String>>,
    shape: Shape,
    #[serde(default = "friction")]
    friction: f64,
    #[serde(default)]
    restitution: f64,
    #[serde(default, deserialize_with = "present")]
    ccd: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    rotation_axis: Option<Axis>,
    #[serde(default, deserialize_with = "present")]
    velocity: Option<Vector>,
    #[serde(default, deserialize_with = "present")]
    angular_velocity: Option<Vector>,
    #[serde(default, deserialize_with = "present")]
    mass: Option<f64>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Axis {
    X,
    Y,
    Z,
    Locked,
}
#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum At {
    Local(Vector),
    World(Vector),
}
#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Space {
    Local,
    #[default]
    World,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Force {
    target: String,
    start: u64,
    end: u64,
    newtons: Vector,
    #[serde(default)]
    space: Space,
    #[serde(default, deserialize_with = "present")]
    at: Option<At>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Impulse {
    target: String,
    step: u64,
    vector: Vector,
    #[serde(default, deserialize_with = "present")]
    at: Option<At>,
}
impl From<At> for Point {
    fn from(v: At) -> Self {
        match v {
            At::Local(p) => Point::Local(p),
            At::World(p) => Point::World(p),
        }
    }
}
struct ActiveForce {
    index: usize,
    end: u64,
    newtons: Vector,
    space: Space,
    at: Option<At>,
}
struct Schedule<'a> {
    impulses: std::iter::Peekable<std::vec::IntoIter<(usize, &'a Impulse)>>,
    pending: std::iter::Peekable<std::vec::IntoIter<(usize, &'a Force)>>,
    active: Vec<ActiveForce>,
    loaded: bool,
    loads: Vec<Load>,
}
impl<'a> Schedule<'a> {
    fn new(config: &'a Config, names: &[&str]) -> Self {
        let ids: BTreeMap<_, _> = names
            .iter()
            .copied()
            .enumerate()
            .map(|(i, name)| (name, i))
            .collect();
        let mut impulses: Vec<_> = config
            .impulses
            .iter()
            .map(|f| (ids[f.target.as_str()], f))
            .collect();
        impulses.sort_by_key(|(_, f)| f.step);
        let mut forces: Vec<_> = config
            .forces
            .iter()
            .map(|f| (ids[f.target.as_str()], f))
            .collect();
        // Simultaneous forces sum in activation order, then authoring order.
        forces.sort_by_key(|(_, f)| f.start);
        Self {
            pending: forces.into_iter().peekable(),
            active: Vec::new(),
            loaded: false,
            impulses: impulses.into_iter().peekable(),
            loads: vec![Load::default(); names.len()],
        }
    }
    fn prepare(&mut self, world: &mut World, tick: u64) -> Result<(), &'static str> {
        while let Some((index, impulse)) = self.impulses.next_if(|(_, i)| i.step == tick) {
            world.impulse(index, impulse.vector, impulse.at.map(Point::from))?;
        }
        // Rules enqueue after integration. Preserve that order ahead of authored
        // loads that activate at the start of the following tick.
        while let Some((index, f)) = self.pending.next_if(|(_, f)| f.start == tick) {
            self.active.push(ActiveForce {
                index,
                end: f.end,
                newtons: f.newtons,
                space: f.space,
                at: f.at,
            });
        }
        if self.active.is_empty() {
            if self.loaded {
                self.loads.fill(Load::default());
                world.set_loads(&[])?;
                self.loaded = false;
            }
            return Ok(());
        }
        self.loads.fill(Load::default());
        for f in &self.active {
            if !world.is_enabled(f.index) {
                continue;
            }
            self.loads[f.index].add_force(
                world.body(f.index).ok_or("Unknown force target")?,
                f.newtons,
                matches!(f.space, Space::Local),
                f.at.map(Point::from),
            );
        }
        self.active.retain(|f| f.end > tick);
        world.set_loads(&self.loads)?;
        self.loaded = true;
        Ok(())
    }
    fn enqueue(&mut self, force: ActiveForce) -> Result<(), &'static str> {
        if self.active.len() >= 4096 {
            return Err("Too many simultaneous forces");
        }
        self.active.push(force);
        Ok(())
    }
}

fn valid_load(vector: Vector, at: Option<At>) -> bool {
    let valid = |v: Vector| v.iter().all(|x| x.abs() <= 1e6);
    valid(vector)
        && !at.is_some_and(|v| {
            !valid(match v {
                At::World(p) | At::Local(p) => p,
            })
        })
}
// Resolve names only after all prefab colliders have been placed.
pub(super) struct Layers<'a>(BTreeMap<&'a str, u16>);

impl Spec {
    fn layer(&self) -> &str {
        self.layer.as_deref().unwrap_or("default")
    }
}

impl<'a> Layers<'a> {
    fn new(bodies: &'a Names<Spec>) -> Result<Self, String> {
        let names: BTreeSet<_> = bodies.values().map(Spec::layer).collect();
        if names.len() > 16 || names.iter().any(|name| !super::valid_name(name)) {
            return Err("Expected at most 16 valid collision layers".into());
        }
        Ok(Self(
            names
                .into_iter()
                .enumerate()
                .map(|(i, name)| (name, 1 << i))
                .collect(),
        ))
    }

    fn mask(&self, spec: &Spec, allowed: Option<&[String]>) -> Result<u16, String> {
        let mut mask = u16::MAX;
        if let Some(names) = allowed.or(spec.collides_with.as_deref()) {
            mask = 0;
            for name in names {
                let bit = self
                    .0
                    .get(name.as_str())
                    .ok_or_else(|| format!("Unknown collision layer {name}"))?;
                if mask & bit != 0 {
                    return Err(format!("Duplicate collision layer {name}"));
                }
                mask |= bit;
            }
        }
        Ok(mask)
    }

    fn apply(
        &self,
        world: &mut World,
        index: usize,
        spec: &Spec,
        allowed: Option<&[String]>,
    ) -> Result<(), String> {
        world.set_collision_groups(index, self.0[spec.layer()], self.mask(spec, allowed)?)?;
        Ok(())
    }
}

impl Config {
    pub(super) fn world<'a>(
        &'a self,
        scene: &'a Scene,
    ) -> Result<
        (
            Vec<&'a str>,
            World,
            Layers<'a>,
            Option<platform::Timeline<'a>>,
        ),
        String,
    > {
        if self.backend != "native" || scene.generator != "assembly" {
            return Err("Standalone physics requires backend native and an assembly".into());
        }
        if !(0.001..=1. / 30.).contains(&self.dt) || !(1..=8).contains(&self.substeps) {
            return Err("Expected dt in [0.001, 1/30] and 1..8 substeps".into());
        }
        let mut names = Vec::new();
        let mut bodies = Vec::new();
        for kind in ["fixed", "kinematic", "dynamic"] {
            for (name, spec) in &self.bodies {
                if spec.kind != kind {
                    continue;
                }
                let part = scene
                    .parts
                    .get(name)
                    .ok_or_else(|| format!("Unknown physics part {name}"))?;
                let mesh = spec.contact_surface.is_some();
                if mesh
                    && (kind == "dynamic"
                        || spec.walk.is_some()
                        || spec.sensor
                        || spec.shape != Shape::Box)
                {
                    return Err(format!(
                        "Triangle contacts require a fixed or animated solid box proxy for {name}"
                    ));
                }
                // Rounded boxes are centered and normalized to the authored dimensions.
                // The explicit box collider keeps sharp corners, including for the deck.
                let box_proxy = spec.shape == Shape::Box
                    && part.shape == Shape::Procedural
                    && matches!(
                        part.asset.as_ref().and_then(|id| scene.shapes.get(id)),
                        Some(super::generators::Profile::RoundedBox(_))
                    );
                if part.parent.is_some()
                    || (!mesh
                        && !box_proxy
                        && part.shape != spec.shape
                        && !(spec.sensor && part.shape == Shape::Procedural))
                {
                    return Err(format!("Expected matching root primitive for {name}"));
                }
                let shape = match spec.shape {
                    Shape::Box => Collider::Box,
                    Shape::Cylinder => Collider::Cylinder,
                    Shape::Sphere => Collider::Sphere,
                    _ => return Err(format!("Unsupported collider for {name}")),
                };
                if (spec.walk.is_some() && kind != "kinematic")
                    || spec.walk.as_ref().is_some_and(|w| {
                        !w.0.valid()
                            || spec.sensor
                            || self.gravity[0] != 0.
                            || self.gravity[1] != 0.
                            || self.gravity[2] >= 0.
                    })
                {
                    return Err(format!("Invalid walking body {name}"));
                }
                let mass = if kind == "dynamic" {
                    Some(spec.mass.unwrap_or(1.))
                } else {
                    if spec.mass.is_some()
                        || spec.ccd.is_some()
                        || spec.rotation_axis.is_some()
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
            return Err("Expected fixed, walking or dynamic body".into());
        }
        let layers = Layers::new(&self.bodies)?;
        let walkers: Vec<_> = names
            .iter()
            .enumerate()
            .filter_map(|(i, &n)| self.bodies[n].walk.is_some().then_some(i))
            .collect();
        // A prescribed driver can cross a stationary body within one step.
        // Its speed is independent of the dynamic CCD subdivision schedule.
        let entry = self.timing.is_some() || scene.animation.is_some();
        let mut world = World::with_walkers(bodies, self.gravity, entry, &walkers)?;
        for (i, &name) in names.iter().enumerate() {
            if let Some(Object(v)) = &self.bodies[name].vehicle {
                v.validate(name, scene, self)?;
            }
            layers.apply(&mut world, i, &self.bodies[name], None)?;
            if let Some(m) = self.bodies[name]
                .walk
                .as_ref()
                .and_then(|w| w.0.motor.as_ref())
            {
                world.set_walk_motor(i, m.mass_kg, m.max_force_n)?;
            }
            if self.bodies[name].contact_surface.is_some() {
                let part = &scene.parts[name];
                let asset = part.asset.as_deref().unwrap_or_default();
                if part.shape == Shape::Mesh {
                    let (points, indices) = scene
                        .assets
                        .get(asset)
                        .ok_or("Missing contact mesh")?
                        .surface()?;
                    world.set_contact_surface(i, &points, indices)?;
                } else {
                    let geometry = match part.shape {
                        Shape::Procedural => {
                            let profile = scene.shapes.get(asset).ok_or("Missing contact shape")?;
                            let mesh = profile.geometry()?;
                            match part.sweep_spans {
                                Some(range) => profile.slice(&mesh, range)?,
                                None => mesh,
                            }
                        }
                        _ => super::Geometry::new(part.shape),
                    };
                    world.set_contact_surface(i, &geometry.positions, &geometry.indices)?;
                }
            }
            if let Some(axis) = self.bodies[name].rotation_axis {
                world.restrict_rotation(i, axis as usize)?
            }
        }
        if self.forces.len() > 4096 || self.impulses.len() > 4096 {
            return Err("Expected at most 4096 forces and 4096 impulses".into());
        }

        let forces = self
            .forces
            .iter()
            .map(|f| (&f.target, f.start, f.end, f.newtons, f.at));
        let impulses = self
            .impulses
            .iter()
            .map(|i| (&i.target, i.step, i.step, i.vector, i.at));
        for (target, start, end, vector, at) in forces.chain(impulses) {
            if !self.bodies.get(target).is_some_and(|b| b.kind == "dynamic")
                || start == 0
                || end < start
                || end > 9007199254740991
                || !valid_load(vector, at)
            {
                return Err(format!("Invalid load schedule or dynamic target {target}"));
            }
        }
        let timeline = platform::Timeline::bind(scene, self, &names, &mut world)?;
        Ok((names, world, layers, timeline))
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

pub(super) fn body_poses<'a>(names: &[&'a str], world: &World) -> BTreeMap<&'a str, Option<Pose>> {
    let mut poses = BTreeMap::new();
    for (&name, b) in names.iter().zip(world.bodies()) {
        poses.insert(
            name,
            Some(Pose {
                origin: b.position,
                axes: b.axes(),
            }),
        );
    }
    poses
}

pub(super) struct Run<'a> {
    pub names: Vec<&'a str>,
    pub world: World,
    vehicles: vehicle::Fleet<'a>,
    impacts: impact::Recorder,
    pub(super) walkers: BTreeMap<usize, walking::State>,
    transitions: Vec<walking::Change>,
    timeline: Option<platform::Timeline<'a>>,
    walk_input: Option<(usize, [f64; 2], bool)>,
    sensors: agentic3d_rigid::world::Sensors,
    layers: Layers<'a>,
    config: &'a Config,
    pub h: f64,
    schedule: Schedule<'a>,
    playback: Option<control::Playback>,
}
impl<'a> Run<'a> {
    pub fn new(
        scene: &'a Scene,
        steps: u64,
        control: Option<control::Recording>,
    ) -> Result<Self, String> {
        let Object(config) = scene.physics.as_ref().ok_or("Missing physics settings")?;
        let (names, mut world, layers, timeline) = config.world(scene)?;
        let n = names.len() as u64;
        if !(1..=10000).contains(&steps) || n * n * steps * u64::from(config.substeps) > 20_000_000
        {
            return Err("Simulation budget exceeded. Reduce bodies or steps.".into());
        }
        let sensor_ids: Vec<_> = names
            .iter()
            .enumerate()
            .filter_map(|(i, &name)| config.bodies[name].sensor.then_some(i))
            .collect();
        let mut sensors = world.sensors(&sensor_ids)?;
        sensors.order_by(|id| names[id]);
        Ok(Self {
            vehicles: vehicle::Fleet::new(scene, config, &names, steps)?,
            walkers: names
                .iter()
                .enumerate()
                .filter_map(|(i, &n)| {
                    config.bodies[n]
                        .walk
                        .is_some()
                        .then_some((i, walking::State::default()))
                })
                .collect(),
            timeline,
            transitions: vec![],
            walk_input: None,
            sensors,
            playback: control.map(|c| c.bind(&names, &world, steps)).transpose()?,
            schedule: Schedule::new(config, &names),
            names,
            world,
            layers,
            impacts: Default::default(),
            config,
            h: config.dt / f64::from(config.substeps),
        })
    }
    pub fn prepare_tick(&mut self, tick: u64) -> Result<(), &'static str> {
        if let Some(player) = &mut self.playback {
            player.apply(&mut self.world, self.config.dt)?;
        }
        self.schedule.prepare(&mut self.world, tick)
    }
    fn advance(&mut self, tick: u64) -> Result<BTreeSet<[&'a str; 2]>, &'static str> {
        self.advance_observed(tick, |_| {})
    }
    fn advance_observed(
        &mut self,
        tick: u64,
        mut observe: impl FnMut(&World),
    ) -> Result<BTreeSet<[&'a str; 2]>, &'static str> {
        self.prepare_tick(tick)?;
        self.sensors.begin(&self.world);
        let mut contacts = BTreeSet::new();
        self.impacts.hits.clear();
        for local in 0..self.config.substeps {
            self.intervals(
                (tick - 1) * self.substeps() + u64::from(local),
                |run, left, right| {
                    run.step_interval(tick, local, left, right)?;
                    observe(&run.world);
                    for (a, b) in run.world.contacts() {
                        let mut pair = [run.names[a], run.names[b]];
                        pair.sort();
                        contacts.insert(pair);
                    }
                    Ok(())
                },
            )?;
        }
        Ok(contacts)
    }
    pub(super) fn poses(&self) -> BTreeMap<&'a str, Option<Pose>> {
        let mut poses = body_poses(&self.names, &self.world);
        self.vehicles.poses(&self.names, &mut poses);
        poses
    }
    fn report_observations(&self, output: &mut Value) {
        self.vehicles.report(&self.names, output);
        self.report_characters(output);
        if !self.sensors.active() {
            return;
        }
        let overlaps: Vec<_> = self
            .sensors
            .overlaps()
            .iter()
            .map(|&(a, b)| [self.names[a], self.names[b]])
            .collect();
        let events: Vec<_> = self.sensors.events().iter().map(|&(a, b, enter, substep)| {
            let phase = if enter { "begin" } else { "end" };
            json!({"sensor":self.names[a],"other":self.names[b],"phase":phase,"substep":substep})
        }).collect();
        output["sensors"] = json!({"overlaps":overlaps,"events":events});
    }
    pub(super) fn moving(&self, id: usize) -> bool {
        self.config.bodies[self.names[id]].kind != "fixed"
    }
    pub fn substeps(&self) -> u64 {
        u64::from(self.config.substeps)
    }
}

pub(crate) fn walking_stop_schema() -> Value {
    let name = json!({"type":"string","minLength":1,"maxLength":64});
    json!({"oneOf":[
        {"type":"object","additionalProperties":false,"properties":{"kind":{"const":"support"},"entity":name,"ground":name,"phase":{"enum":["begin","end"]},"triangles":{"type":"array","minItems":1,"maxItems":256,"items":{"type":"integer","minimum":0}}},"required":["kind","entity","phase"]},
        {"type":"object","additionalProperties":false,"properties":{"kind":{"const":"walkPush"},"entity":name,"source":name,"minDistanceMm":{"type":"number","minimum":0}},"required":["kind","entity"]}
    ]})
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Stop {
    Support(walking::Watch),
    #[serde(rename = "walkPush")]
    WalkPush(walking::PushWatch),
}

impl Stop {
    fn validate(&self, run: &Run) -> Result<(), String> {
        match self {
            Self::Support(w) => w.validate(run),
            Self::WalkPush(w) => w.validate(run),
        }
    }
    fn breakpoint(&self, run: &Run, tick: u64) -> Option<Value> {
        let (kind, mut hit) = match self {
            Self::Support(w) => ("support", w.hit(run)?),
            Self::WalkPush(w) => ("walkPush", w.hit(run)?),
        };
        hit["kind"] = json!(kind);
        hit["tick"] = json!(tick);
        Some(hit)
    }
}

pub(crate) fn simulate(
    revision: i64,
    source: &Value,
    steps: u64,
    stride: u64,
    control: Option<control::Recording>,
    options: Option<&Value>,
) -> Result<Value, String> {
    if !(1..=10000).contains(&steps) || !(1..=10000).contains(&stride) {
        return Err("Expected steps and stride in 1..10000".into());
    }
    let scene = parse(&source.to_string())?;
    let mut run = Run::new(&scene, steps, control)?;
    let stop = options
        .and_then(|v| v.get("stop"))
        .map(|v| {
            let watch = Stop::deserialize(v).map_err(|e| e.to_string())?;
            watch.validate(&run)?;
            Ok::<_, String>(watch)
        })
        .transpose()?;
    let mut breakpoint = None;
    if let Some(options) = options.and_then(|v| v.get("impactLog")) {
        run.impacts.start(options, &run.names)?;
    }
    let names = run.names.clone();
    let config = run.config;

    if names.len() as u64 * (1 + steps.div_ceil(stride)) > 10000 {
        return Err("Simulation sample budget exceeded. Increase stride.".into());
    }
    let mut frames = Vec::new();
    let mut contacts = BTreeSet::new();
    let mut spans: Vec<([&str; 2], u64, u64)> = Vec::new();
    let mut latest = BTreeMap::<[&str; 2], usize>::new();
    let mut pairs = 0;

    for tick in 0..=steps {
        if tick > 0 {
            contacts = run.advance(tick)?;
            breakpoint = stop.as_ref().and_then(|watch| watch.breakpoint(&run, tick));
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
        if tick % stride != 0 && tick != steps && breakpoint.is_none() {
            continue;
        }
        pairs += contacts.len() + run.sensors.overlaps().len() + run.sensors.events().len();
        if pairs > 20000 {
            return Err("Contact output budget exceeded. Increase stride.".into());
        }
        let world = &run.world;
        let mut motion = json!({});
        for (&name, b) in names.iter().zip(world.bodies()) {
            motion[name] = json!({"centerMm":b.position,"orientation":b.orientation,"velocityMmS":b.velocity,"spinRadS":b.spin});
        }
        let mut frame =
            json!({"step":tick,"time":tick as f64*config.dt,"motion":motion,"contacts":contacts});
        run.report_observations(&mut frame);
        frames.push(frame);
        if breakpoint.is_some() {
            break;
        }
    }
    let world = &run.world;
    let mut parts = json!({});
    for (&name, b) in names.iter().zip(world.bodies()) {
        if b.mass.is_some() || config.bodies[name].kind == "kinematic" {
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
    let mut report = json!({"revision":revision,"backend":"native","steps":steps,"dt":config.dt,"substeps":config.substeps,"frames":frames,"contactSpans":spans,
      "changes":patch,
      "diagnostics":{"substeps":d.substeps,"sphereSplits":d.sphere_splits,"boxSplits":d.box_splits,"cylinderSplits":d.cylinder_splits,"velocityPasses":d.passes,"velocityLimitHits":d.limit_hits,"normalBlocks":d.normal_blocks,"frictionBlocks":d.friction_blocks,"frictionBudgetHits":d.budget_hits}});
    if stop.is_some() {
        report["breakpoint"] = json!(breakpoint);
    }
    if scene.animation.is_some() && report["changes"].is_object() {
        report["changes"]["animation"] = Value::Null;
    }
    run.impacts.finish(&mut report);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    const TRAY: &str = include_str!("../../../examples/native-tray.json");
    #[test]
    fn collision_layers_use_all_sixteen_bits_and_reject_overflow() {
        let mut specs = Names::new();
        for i in 0..=16 {
            let name = format!("layer{i:02}");
            let body =
                serde_json::from_value(json!({"type":"fixed","shape":"box","layer":name})).unwrap();
            specs.insert(name, body);
        }
        assert!(Layers::new(&specs).is_err());
        specs.remove("layer16");
        let layers = Layers::new(&specs).unwrap();
        let body = &specs["layer00"];
        assert_eq!(layers.mask(body, None).unwrap(), u16::MAX);
        assert_eq!(layers.mask(body, Some(&[])).unwrap(), 0);
        assert_eq!(
            layers
                .mask(body, Some(&["layer15".into(), "layer00".into()]))
                .unwrap(),
            0x8001
        );
    }

    #[test]
    fn controller_targets_and_input_limits() {
        let scene: Value = serde_json::from_str(TRAY).unwrap();
        let input = json!({"target":"marble","speed":80,"inputs":[{"x":1,"y":0,"ticks":3}]});
        let play = |v| {
            simulate(
                1,
                &scene,
                3,
                1,
                Some(serde_json::from_value(v).unwrap()),
                None,
            )
        };
        let result = play(input.clone()).unwrap();
        assert_ne!(
            result["frames"][1]["motion"]["marble"],
            simulate(1, &scene, 3, 1, None, None).unwrap()["frames"][1]["motion"]["marble"]
        );
        for (path, value) in [
            ("/target", json!("tray")),
            ("/target", json!("missing")),
            ("/speed", json!(0)),
            ("/inputs/0/ticks", json!(2)),
            ("/inputs/0/ticks", json!(4)),
            ("/inputs/0/x", json!(1.01)),
        ] {
            let mut bad = input.clone();
            *bad.pointer_mut(path).unwrap() = value;
            assert!(play(bad).is_err(), "{path}");
        }
        let mut action = input;
        action["inputs"][0]["action"] = json!(true);
        assert!(play(action).is_err());
    }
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
            assert!(simulate(1, &scene, 1, 1, None, None).is_err(), "{path}");
        }
        let mut scene: Value = serde_json::from_str(TRAY).unwrap();
        scene["physics"]["bodies"]["marble"]
            .as_object_mut()
            .unwrap()
            .remove("ccd");
        assert!(simulate(1, &scene, 1, 1, None, None).is_ok());
    }
    #[test]
    fn force_expires_on_tick_boundary_and_axis_lock_preserves_translation() {
        let mut scene: Value = serde_json::from_str(TRAY).unwrap();
        let p = &mut scene["physics"];
        p["gravity"] = json!([0, 0, 0]);
        p["dt"] = json!(0.01);
        p["substeps"] = json!(4);
        let ball = &mut p["bodies"]["marble"];
        ball["velocity"] = json!([0, 0, 0]);
        ball["mass"] = json!(2);
        ball["rotationAxis"] = json!("z");
        p["forces"] = json!([{"target":"marble","start":2,"end":3,"newtons":[2,0,0],"at":{"world":[-40,3,55]}}]);
        let report = simulate(1, &scene, 4, 1, None, None).unwrap();
        let end = &report["frames"][4]["motion"]["marble"];
        // 1000 mm/s² for 20 ms, followed by 10 ms of free drift.
        assert!((end["centerMm"][0].as_f64().unwrap() + 39.6).abs() < 1e-10);
        assert_eq!(end["velocityMmS"], json!([20., 0., 0.]));
        // Torque z = -6000 kg mm²/s². Solid sphere inertia = 28.8 kg mm².
        assert!((end["spinRadS"][2].as_f64().unwrap() + 120. / 28.8).abs() < 1e-10);
        assert_eq!(end["spinRadS"][1], 0.);
        scene["physics"]["bodies"]["marble"]["rotationAxis"] = json!("locked");
        let locked = simulate(1, &scene, 4, 1, None, None).unwrap();
        let fixed = &locked["frames"][4]["motion"]["marble"];
        assert_eq!(fixed["centerMm"], end["centerMm"]);
        assert_eq!(fixed["spinRadS"], json!([0., 0., 0.]));
        for invalid in [
            json!({"start":1,"end":2,"target":"tray","newtons":[1,0,0]}),
            json!({"start":3,"end":2,"target":"marble","newtons":[1,0,0]}),
        ] {
            scene["physics"]["forces"] = json!([invalid]);
            assert!(simulate(1, &scene, 1, 1, None, None).is_err());
        }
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
        let discrete = simulate(1, &scene, 1, 1, None, None).unwrap();
        assert!(discrete["contactSpans"].as_array().unwrap().is_empty());
        scene["physics"]["bodies"]["marble"]["ccd"] = json!(true);
        let hit = simulate(1, &scene, 1, 1, None, None).unwrap();
        let end = &hit["frames"][1]["motion"]["marble"];
        assert_eq!(hit["diagnostics"]["sphereSplits"], 1);
        assert_eq!(hit["contactSpans"][0]["pair"], json!(["marble", "stop"]));
        assert!((end["centerMm"][0].as_f64().unwrap() + 14.).abs() < 1e-9);
        assert_eq!(end["velocityMmS"][0], -18000.);
        scene["physics"]["bodies"]["marble"]["velocity"] = json!([500000, 0, 0]);
        assert!(simulate(1, &scene, 1, 1, None, None)
            .unwrap_err()
            .contains("512"));
    }
    #[test]
    fn out_of_bounds_motion_preserves_samples_without_a_render_patch() {
        let mut scene: Value = serde_json::from_str(TRAY).unwrap();
        scene["physics"]["bodies"]["marble"]["velocity"] = json!([0, 0, 20000]);
        let result = simulate(1, &scene, 120, 120, None, None).unwrap();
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
