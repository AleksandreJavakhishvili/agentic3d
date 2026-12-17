//! Live and recorded game sessions over the same rigid Run used by simulate and GLB.
use super::{
    control::{Axes, Settings},
    json, parse, present, valid_load, ActiveForce, At, BTreeMap, BTreeSet, Deserialize, Object,
    Point, Run, Space, Value, Vector,
};
use agentic3d_rigid::game::{Decision, State, Status};
use indexmap::IndexMap;
use std::collections::VecDeque;
mod beam;
mod follow;
mod sensor;
mod tape;
#[cfg(not(target_arch = "wasm32"))]
pub(crate) mod timing;
pub(crate) mod trace;
use sensor::{Sensor, Watch};
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::scene) struct Game {
    #[serde(default, deserialize_with = "present")]
    follow: Option<Object<follow::Follow>>,
    #[serde(default, rename = "invisibleMeshes")]
    invisible_meshes: Vec<String>,
    #[serde(default, deserialize_with = "present")]
    lighting: Option<String>,
    mode: String,
    player: String,
    instructions: String,
    goal: i64,
    entities: IndexMap<String, Object<Entity>>,
    rules: Vec<Object<Rule>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entity {
    #[serde(default, deserialize_with = "present")]
    sensor: Option<Object<Sensor>>,
    #[serde(default, deserialize_with = "present")]
    controller: Option<Object<Settings>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Rule {
    on: Trigger,
    #[serde(default)]
    once: bool,
    #[serde(default, deserialize_with = "present")]
    min_score: Option<i64>,
    #[serde(default, deserialize_with = "present")]
    touching: Option<[String; 2]>,
    actions: Vec<Action>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "type", rename_all = "lowercase")]
enum Trigger {
    #[serde(rename = "rayTransit")]
    Beam {
        query: beam::Query,
        target: String,
    },
    Support(super::walking::Watch),
    #[serde(rename = "walkPush")]
    WalkPush(super::walking::PushWatch),
    Enter {
        entity: String,
        #[serde(default, deserialize_with = "present")]
        other: Option<String>,
    },
    Exit {
        entity: String,
        #[serde(default, deserialize_with = "present")]
        other: Option<String>,
    },
    Impact {
        entity: String,
        other: String,
        #[serde(flatten)]
        bounds: super::impact::Bounds,
    },
    Contact {
        entity: String,
        other: String,
    },
    Timer {
        ticks: u64,
    },
    Action {},
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "type", rename_all = "lowercase")]
enum Action {
    Collisions {
        target: String,
        #[serde(rename = "collidesWith", default, deserialize_with = "present")]
        allowed: Option<Vec<String>>,
    },
    Reset {
        target: String,
    },
    Enable {
        target: String,
        value: bool,
    },
    Score {
        amount: i32,
    },
    Finish {
        status: String,
    },
    Force {
        target: String,
        ticks: u64,
        newtons: Vector,
        #[serde(default)]
        space: Space,
        #[serde(default, deserialize_with = "present")]
        at: Option<At>,
    },
    Impulse {
        target: String,
        vector: Vector,
        #[serde(default, deserialize_with = "present")]
        at: Option<At>,
    },
}
fn pair<'a>(a: &'a str, b: &'a str) -> [&'a str; 2] {
    if a < b {
        [a, b]
    } else {
        [b, a]
    }
}
fn event(tick: u64, kind: &str, entity: &str, other: Option<&str>) -> Value {
    let mut e = json!({"type":kind,"tick":tick,"entity":entity});
    if let Some(b) = other {
        e["other"] = json!(b);
    }
    e
}
#[derive(Default)]
struct Events {
    watch_rule: Option<usize>,
    fired: Option<u64>,
    history: VecDeque<Value>,
    trace: Option<Box<trace::Trace>>,
}
impl Events {
    fn emit(&mut self, tick: u64, kind: &str, entity: &str, other: Option<&str>) {
        if let Some(trace) = &mut self.trace {
            trace.event(tick, kind, entity, other);
            return;
        }
        if self.history.len() == 128 {
            self.history.pop_front();
        }
        self.history.push_back(event(tick, kind, entity, other));
    }
}
#[cfg(feature = "desktop")]
pub(crate) mod desktop;
#[cfg(any(feature = "web-export", target_arch = "wasm32"))]
mod overlay;
#[cfg(all(feature = "web-export", not(target_arch = "wasm32")))]
pub(crate) mod package;
#[cfg(target_arch = "wasm32")]
mod web;

struct Session<'a> {
    game: &'a Game,
    scene: &'a super::Scene,
    camera: Option<follow::Tracker<'a>>,
    overrides: BTreeMap<&'a str, &'a [String]>,
    disabled: indexmap::IndexSet<&'a str>,
    attachments: BTreeMap<&'a str, &'a str>,
    watches: IndexMap<&'a str, Watch<'a>>,
    beams: Vec<beam::Beam<'a>>,
    run: Run<'a>,
    ids: BTreeMap<&'a str, usize>,
    drivers: Vec<super::control::Driver>,
    events: Events,
    state: State,
    previous: BTreeSet<[&'a str; 2]>,
    tick: u64,
    work: u64,
    status: &'static str,
}

fn load(mut source: Value) -> Result<(super::Scene, Game), String> {
    let game = source
        .as_object_mut()
        .and_then(|s| s.remove("game"))
        .ok_or("Expected scene.game")?;
    let Object(game): Object<Game> =
        serde_json::from_value(game).map_err(|e| format!("Unsupported game: {e}"))?;
    let scene = parse(&source.to_string())?;
    Ok((scene, game))
}

// Use the player's binding checks before committing any playable revision.
pub(in crate::scene) fn validate(scene: &super::Scene, game: &Game) -> Result<(), String> {
    Session::new(scene, game, 1).map(|_| ())
}

impl<'a> Session<'a> {
    fn new(scene: &'a super::Scene, game: &'a Game, steps: u64) -> Result<Self, String> {
        if game
            .lighting
            .as_deref()
            .is_some_and(|s| !matches!(s, "default" | "studio"))
            || game.mode != "sandbox"
            || !(1..=180).contains(&game.instructions.trim().encode_utf16().count())
            || !(1..=1000000).contains(&game.goal)
            || game.rules.len() > 256
        {
            return Err(
                "Expected sandbox game with instructions, goal and at most 256 rules".into(),
            );
        }
        let mut run = Run::new(scene, steps, None)?;
        let ids: BTreeMap<_, _> = run
            .names
            .iter()
            .copied()
            .enumerate()
            .map(|(i, name)| (name, i))
            .collect();
        let dynamic = |name: &str| {
            run.config
                .bodies
                .get(name)
                .is_some_and(|b| b.kind == "dynamic")
        };
        let walking = |name: &str| {
            run.config
                .bodies
                .get(name)
                .is_some_and(|b| b.walk.is_some())
        };
        if !dynamic(&game.player) && !walking(&game.player) {
            return Err("Expected dynamic or walking player".into());
        }
        if game
            .invisible_meshes
            .iter()
            .any(|n| !scene.parts.contains_key(n))
        {
            return Err("Unknown invisible mesh".into());
        }
        // A disabled rigid root hides attached visuals. Explicitly hiding an
        // individual mesh does not disable its parent or sibling colliders.
        let mut attachments = BTreeMap::new();
        let mut poses = run.poses();
        for name in scene.parts.keys() {
            if attachments.contains_key(name.as_str()) {
                continue;
            }
            // Resolve once to validate missing parents and cycles before walking.
            crate::scene::world_pose(name, &scene.parts, &mut poses)?;
            let mut path = Vec::new();
            let mut root = name.as_str();
            while let Some(parent) = scene.parts[root].parent.as_deref() {
                path.push(root);
                if let Some(&known) = attachments.get(parent) {
                    root = known;
                    break;
                }
                root = parent;
            }
            for child in path {
                attachments.insert(child, root);
            }
        }
        attachments.retain(|_, root| ids.contains_key(*root));
        let camera = game
            .follow
            .as_ref()
            .map(|Object(f)| f.bind(scene, &game.player, &run, &attachments))
            .transpose()?;
        let disabled = indexmap::IndexSet::new();
        let mut drivers = Vec::new();
        let mut watches = IndexMap::new();
        for (name, Object(entity)) in &game.entities {
            if !scene.parts.contains_key(name) {
                return Err(format!("Unknown entity {name}"));
            }
            if let Some(Object(sensor)) = &entity.sensor {
                let actor = sensor.watch.as_deref().unwrap_or(&game.player);
                if !(dynamic(actor) || walking(actor))
                    || sensor.radius <= 0.
                    || sensor.radius > 10000.
                {
                    return Err(format!("Invalid radius or watched body for sensor {name}"));
                }
                if run.config.bodies.get(name).is_some_and(|b| b.sensor) {
                    return Err(format!("Choose one sensor type for {name}"));
                }
                let mut watch = Watch::new(actor, sensor.radius);
                watch.sample(name, scene, &disabled, &mut poses)?;
                watches.insert(name.as_str(), watch);
            }
            if let Some(Object(settings)) = &entity.controller {
                drivers.push(settings.bind(
                    *ids.get(name.as_str()).ok_or("Missing controller body")?,
                    &run.world,
                )?);
            }
        }
        let mut beams = Vec::new();
        let solid = |id: &str| run.config.bodies.get(id).is_some_and(|body| !body.sensor);
        let valid_pair = |a: &str, b: &str| a != b && solid(a) && solid(b);
        for (index, Object(rule)) in game.rules.iter().enumerate() {
            let valid = match &rule.on {
                Trigger::Beam { query, target } => {
                    beams.push(beam::Beam::bind(index, query, target, scene, &run, &ids)?);
                    true
                }
                Trigger::WalkPush(watch) => {
                    watch.validate(&run)?;
                    true
                }
                Trigger::Support(watch) => {
                    watch.validate(&run)?;
                    true
                }
                Trigger::Enter { entity, other } | Trigger::Exit { entity, other }
                    if run.config.bodies.get(entity).is_some_and(|b| b.sensor) =>
                {
                    other.as_deref().is_none_or(solid)
                }
                Trigger::Enter { entity, other } | Trigger::Exit { entity, other } => watches
                    .get(entity.as_str())
                    .is_some_and(|w| other.as_deref().is_none_or(|a| a == w.actor)),
                Trigger::Contact { entity, other } => valid_pair(entity, other),
                Trigger::Impact {
                    entity,
                    other,
                    bounds,
                } => {
                    if !valid_pair(entity, other) || !(dynamic(entity) || dynamic(other)) {
                        return Err(
                            "Impact requires distinct rigid bodies including a dynamic body".into(),
                        );
                    }
                    run.impacts.bind(
                        index,
                        [ids[entity.as_str()], ids[other.as_str()]],
                        *bounds,
                    )?;
                    true
                }
                Trigger::Timer { ticks } => (1..=10000000).contains(ticks),
                Trigger::Action {} => true,
            };
            if !valid
                || rule
                    .touching
                    .as_ref()
                    .is_some_and(|[a, b]| !valid_pair(a, b))
                || rule
                    .min_score
                    .is_some_and(|s| s.unsigned_abs() > 9007199254740991)
                || !(1..=32).contains(&rule.actions.len())
            {
                return Err("Invalid game rule".into());
            }
            for action in &rule.actions {
                let valid = match action {
                    Action::Collisions { target, allowed } => {
                        let spec = run
                            .config
                            .bodies
                            .get(target)
                            .ok_or("Missing collision target")?;
                        run.layers.mask(spec, allowed.as_deref())?;
                        true
                    }
                    Action::Reset { target } if dynamic(target) => {
                        run.world.remember_spawn(ids[target.as_str()])?;
                        true
                    }
                    Action::Reset { target } => walking(target),
                    Action::Enable { target, .. } => scene.parts.contains_key(target),
                    Action::Score { amount } => (-10000..=10000).contains(amount),
                    Action::Finish { status } => matches!(status.as_str(), "won" | "lost"),
                    Action::Force {
                        target,
                        ticks,
                        newtons,
                        at,
                        ..
                    } => {
                        dynamic(target) && (1..=12000).contains(ticks) && valid_load(*newtons, *at)
                    }
                    Action::Impulse { target, vector, at } => {
                        dynamic(target) && valid_load(*vector, *at)
                    }
                };
                if !valid {
                    return Err("Invalid game action".into());
                }
            }
        }
        Ok(Self {
            camera,
            overrides: BTreeMap::new(),
            disabled,
            attachments,
            game,
            scene,
            watches,
            beams,
            run,
            ids,
            drivers,
            events: Events::default(),
            state: State::default(),
            previous: BTreeSet::new(),
            tick: 0,
            work: 0,
            status: "playing",
        })
    }
    fn step(&mut self, axes: [f64; 2], down: bool) -> Result<(), String> {
        if self.status != "playing" {
            return Ok(());
        }
        self.tick += 1;
        let tick = self.tick;
        let Self {
            run,
            camera,
            disabled,
            overrides,
            scene,
            watches,
            beams,
            game,
            ids,
            drivers,
            state,
            events,
            previous,
            work,
            ..
        } = self;

        let pressed = state.begin(down);
        for driver in drivers.iter_mut() {
            driver.apply(&mut run.world, run.config.dt, axes)?;
        }
        run.vehicles.drive(ids[game.player.as_str()], axes, down);
        run.walk_input = Some((ids[game.player.as_str()], axes, pressed));
        let mut hits = [false; 256];
        for beam in beams.iter_mut() {
            beam.begin(&run.world, disabled);
        }
        let contacts = run.advance_observed(tick, |world| {
            for beam in beams.iter_mut() {
                beam.sample(world, &mut hits);
            }
        })?;
        for &(a, b, enter, _) in run.sensors.events() {
            events.emit(
                tick,
                if enter { "enter" } else { "exit" },
                run.names[a],
                Some(run.names[b]),
            );
        }
        if !watches.is_empty() {
            let mut poses = run.poses();
            for (&name, watch) in watches.iter_mut() {
                watch.sample(name, scene, disabled, &mut poses)?;
                if watch.entered {
                    events.emit(tick, "enter", name, Some(watch.actor));
                }
                if watch.exited {
                    events.emit(tick, "exit", name, Some(watch.actor));
                }
            }
        }
        for &[a, b] in contacts.difference(previous) {
            events.emit(tick, "contact", a, Some(b));
        }
        if pressed {
            events.emit(tick, "action", &game.player, None);
        }
        let mut reset = false;
        let mut snap = false;
        let boundary = |entity: &str, other: &Option<String>, enter: bool| {
            watches
                .get(entity)
                .is_some_and(|w| if enter { w.entered } else { w.exited })
                || run.sensors.events().iter().any(|&(a, b, phase, _)| {
                    phase == enter
                        && run.names[a] == entity
                        && other.as_deref().is_none_or(|id| id == run.names[b])
                })
        };
        'rules: for (index, Object(rule)) in game.rules.iter().enumerate() {
            let mut observation = None;
            let source = match &rule.on {
                Trigger::Beam { target, .. } if hits[index] => target,
                Trigger::Support(watch) => {
                    let Some(hit) = watch.hit(run) else { continue };
                    observation = Some(("support", hit));
                    &watch.entity
                }
                Trigger::WalkPush(watch) => {
                    let Some(hit) = watch.hit(run) else { continue };
                    observation = Some(("push", hit));
                    &watch.entity
                }
                Trigger::Enter { entity, other } if boundary(entity, other, true) => entity,
                Trigger::Exit { entity, other } if boundary(entity, other, false) => entity,
                Trigger::Impact { entity, .. } if run.impacts.hits.contains_key(&index) => entity,
                Trigger::Contact { entity, other } => {
                    let p = pair(entity, other);
                    if !contacts.contains(&p) || previous.contains(&p) {
                        continue;
                    }
                    entity
                }
                Trigger::Timer { ticks } if tick % ticks == 0 => &game.player,
                Trigger::Action {} if pressed => &game.player,
                _ => continue,
            };
            let touching = rule
                .touching
                .as_ref()
                .is_none_or(|[a, b]| contacts.contains(&pair(a, b)));
            let decision = state.gate(index as u8, rule.min_score.unwrap_or(i64::MIN), touching);
            if let Some(trace) = &mut events.trace {
                trace.rule(
                    tick,
                    index,
                    decision,
                    run.impacts.hits.get(&index),
                    observation,
                    &run.names,
                );
            }
            if decision != Decision::Fired {
                continue;
            }
            if events.watch_rule == Some(index) && events.fired.is_none() {
                events.fired = Some(tick);
            }
            if rule.once {
                state.spend(index as u8);
            }
            if matches!(rule.on, Trigger::Timer { .. }) {
                events.emit(tick, "timer", source, None);
            }
            for action in &rule.actions {
                *work += 1;
                if *work > 1000000 {
                    return Err("Game action budget exceeded".into());
                }
                match action {
                    Action::Collisions { target, allowed } => {
                        run.layers.apply(
                            &mut run.world,
                            ids[target.as_str()],
                            &run.config.bodies[target],
                            allowed.as_deref(),
                        )?;
                        if let Some(names) = allowed {
                            overrides.insert(target.as_str(), names);
                        } else {
                            overrides.remove(target.as_str());
                        }
                        events.emit(tick, "collisions", target, None);
                    }
                    Action::Reset { target } => {
                        let id = ids[target.as_str()];
                        run.world.reset_body(id)?;
                        run.vehicles.reset(id);
                        if let Some(state) = run.walkers.get_mut(&id) {
                            state.reset_pose();
                        }
                        for driver in drivers.iter_mut() {
                            driver.reset(id);
                        }
                        reset = true;
                        snap |= camera.as_ref().is_some_and(|c| c.root == target);
                        events.emit(tick, "reset", target, None);
                    }
                    Action::Enable { target, value } => {
                        if let Some(&id) = ids.get(target.as_str()) {
                            run.world.set_enabled(id, *value)?;
                        }
                        if *value {
                            disabled.shift_remove(target.as_str());
                        } else {
                            disabled.insert(target.as_str());
                        }
                        events.emit(
                            tick,
                            if *value { "enabled" } else { "disabled" },
                            target,
                            None,
                        );
                    }
                    Action::Score { amount } => {
                        state.award(*amount);
                        events.emit(tick, "score", source, None);
                    }
                    Action::Finish { status } => {
                        state.finish(if status == "won" {
                            Status::Won
                        } else {
                            Status::Lost
                        });
                        break 'rules;
                    }
                    Action::Force {
                        target,
                        ticks,
                        newtons,
                        space,
                        at,
                    } => {
                        if disabled.contains(target.as_str()) {
                            continue;
                        }
                        run.schedule.enqueue(ActiveForce {
                            index: ids[target.as_str()],
                            end: tick + ticks,
                            newtons: *newtons,
                            space: *space,
                            at: *at,
                        })?;
                        events.emit(tick, "force", target, None);
                    }
                    Action::Impulse { target, vector, at } => {
                        if disabled.contains(target.as_str()) {
                            continue;
                        }
                        run.world
                            .impulse(ids[target.as_str()], *vector, at.map(Point::from))?;
                        events.emit(tick, "impulse", target, None);
                    }
                }
            }
        }
        if reset && !watches.is_empty() {
            let mut poses = run.poses();
            for (&name, watch) in watches.iter_mut() {
                watch.rebase();
                watch.sample(name, scene, disabled, &mut poses)?;
            }
        }
        if let Some(camera) = camera {
            camera.advance(scene, run, snap)?;
        }
        *previous = contacts;
        self.status = match state.end(game.goal) {
            Status::Won => "won",
            Status::Lost => "lost",
            Status::Playing => return Ok(()),
        };
        events.emit(tick, self.status, &game.player, None);
        Ok(())
    }
    fn hidden(&self) -> indexmap::IndexSet<&str> {
        self.disabled
            .iter()
            .copied()
            .chain(
                self.attachments
                    .iter()
                    .filter_map(|(&id, &root)| self.disabled.contains(root).then_some(id)),
            )
            .chain(self.game.invisible_meshes.iter().map(String::as_str))
            .collect()
    }
    fn report_camera(&self, report: &mut Value) {
        if let Some(camera) = &self.camera {
            let c = &self.scene.camera.0;
            report["camera"] = json!({"eye":camera.translate(c.eye),"target":camera.translate(c.target),"span":c.span});
        }
    }
    fn report(&self) -> Value {
        let Self {
            run,
            status,
            tick,
            state,
            events,
            ..
        } = self;
        let mut positions = json!({});
        for (name, body) in run.names.iter().zip(run.world.bodies()) {
            positions[*name] = json!(body.position);
        }
        let mut report = json!({"status":status,"ticks":tick,"score":state.score,"events":events.history,"centersMm":positions});
        self.report_camera(&mut report);
        self.run.report_observations(&mut report);
        if !self.overrides.is_empty() {
            report["collisionOverrides"] = json!(self.overrides);
        }
        let hidden = self.hidden();
        if !hidden.is_empty() {
            report["hidden"] = json!(hidden);
        }
        report
    }
}
fn duration(inputs: &[Object<Axes>]) -> Result<u64, String> {
    let mut steps = 0;
    for Object(input) in inputs {
        input.axes()?;
        steps += input.ticks;
    }
    Ok(steps)
}
pub(crate) fn play(source: Value, args: &Value) -> Result<Value, String> {
    let (scene, game) = load(source)?;
    let inputs: Vec<Object<Axes>> =
        serde_json::from_value(args["inputs"].clone()).map_err(|e| e.to_string())?;
    let steps = duration(&inputs)?;
    let mut session = Session::new(&scene, &game, steps)?;
    if let Some(options) = args.get("trace") {
        session.events.trace = Some(Box::new(trace::Trace::new(options, &mut session, steps)?));
    }
    Ok(advance(&mut session, &inputs, steps)?.unwrap_or_else(|| session.report()))
}

fn advance(
    session: &mut Session<'_>,
    inputs: &[Object<Axes>],
    steps: u64,
) -> Result<Option<Value>, String> {
    for Object(input) in inputs {
        let axes = input.axes()?;
        for _ in 0..input.ticks.min(steps - session.tick) {
            session.step(axes, input.action)?;
            if let Some(mut trace) = session.events.trace.take() {
                if trace.after_step(session, steps)? {
                    let mut report = trace.finish(session.run.config.dt);
                    session.run.impacts.finish(&mut report);
                    return Ok(Some(report));
                }
                session.events.trace = Some(trace);
            }
            if session.tick == steps || session.status != "playing" {
                return Ok(None);
            }
        }
    }
    Ok(None)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Still {
    inputs: Vec<Object<Axes>>,
    #[serde(default, deserialize_with = "present")]
    tick: Option<u64>,
}

pub(crate) fn freeze(source: &mut Value, replay: &Value) -> Result<Value, String> {
    let Object(Still { inputs, tick }) =
        Object::<Still>::deserialize(replay).map_err(|e| e.to_string())?;
    let steps = duration(&inputs)?;
    let requested = tick.unwrap_or(steps);
    if requested > steps {
        return Err("Replay tick exceeds recording duration".into());
    }
    let scene = parse(&source.to_string())?;
    let Object(game) = scene.game.as_ref().ok_or("Expected scene.game")?;
    let mut session = Session::new(&scene, game, steps)?;
    advance(&mut session, &inputs, requested)?;

    // Expand placed objects so individual instances can move or disappear.
    // A hidden parent's transform still contributes to its visible children.
    let hidden = session.hidden();
    let mut poses = session.run.poses();
    let mut parts = json!({});
    for (id, part) in &scene.parts {
        if hidden.contains(id.as_str()) {
            continue;
        }
        let mut visible = part.clone();
        let pose = crate::scene::world_pose(id, &scene.parts, &mut poses)?;
        visible.parent = None;
        visible.position = pose.origin;
        visible.rotation = crate::scene::prefab::angles(pose.axes);
        parts[id] = serde_json::to_value(visible).map_err(|e| e.to_string())?;
    }
    for key in ["game", "physics", "animation", "prefabs", "instances"] {
        source.as_object_mut().unwrap().remove(key);
    }
    source["parts"] = parts;
    session.report_camera(source);
    Ok(
        json!({"requestedTick":requested,"tick":session.tick,"status":session.status,"score":session.state.score}),
    )
}

#[cfg(test)]
mod vehicle_tests {
    use super::*;

    #[test]
    fn canal_sprint_and_invalid_axles() {
        let mut scene: Value =
            serde_json::from_str(include_str!("../../../../examples/canal-sprint.json")).unwrap();
        let inputs: Value = serde_json::from_str(include_str!(
            "../../../../examples/replays/canal-sprint.json"
        ))
        .unwrap();
        let result = play(scene.clone(), &inputs).unwrap();
        assert_eq!(result["status"], "won");
        assert_eq!(result["ticks"], 263);
        assert_eq!(result["score"], 2);
        assert_eq!(
            result["vehicles"]["kart"]["wheels"]
                .as_array()
                .unwrap()
                .len(),
            4
        );
        scene["parts"]["frontL"]["position"][2] = json!(0);
        assert!(play(scene, &inputs).unwrap_err().contains("unloaded axle"));
    }

    #[test]
    fn wheel_center_tracks_compression_and_steering_turns_axle() {
        let source: Value =
            serde_json::from_str(include_str!("../../../../examples/canal-sprint.json")).unwrap();
        let (scene, game) = load(source).unwrap();
        let mut session = Session::new(&scene, &game, 1).unwrap();
        session.step([1., 1.], false).unwrap();
        let poses = session.run.poses();
        let chassis = poses["kart"].unwrap();
        let wheel = poses["frontL"].unwrap();
        let report = session.report();
        let reading = &report["vehicles"]["kart"]["wheels"][1];
        let sag = reading["compressionMm"].as_f64().unwrap();
        assert!(sag > 0.);
        let offset = chassis.rotate([-5.6, 6., -3. + sag]);
        let angle = 14f64.to_radians();
        let axis = chassis.rotate([angle.cos(), -angle.sin(), 0.]);
        for i in 0..3 {
            assert!((wheel.origin[i] - chassis.origin[i] - offset[i]).abs() < 1e-8);
            assert!((wheel.axes[2][i] - axis[i]).abs() < 1e-8);
        }
    }
}
