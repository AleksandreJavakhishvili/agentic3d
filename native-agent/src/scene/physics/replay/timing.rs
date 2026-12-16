//! Search press timing while preserving the movement track and other presses.
use super::{
    json, load, present, tape::Tape, Axes, BTreeMap, Deserialize, Game, Object, Session, Value,
};
use crate::scene::Scene;
use serde::Serialize;

#[derive(Deserialize)]
struct Search {
    inputs: Vec<Object<Axes>>,
    from: usize,
    through: usize,
    #[serde(default = "one")]
    hold: usize,
    #[serde(default, deserialize_with = "present")]
    press: Option<usize>,
    #[serde(default, deserialize_with = "present")]
    rule: Option<usize>,
    #[serde(default)]
    substeps: Vec<u8>,
    #[serde(default)]
    backends: Vec<String>,
    #[serde(default)]
    payloads: Vec<Object<BTreeMap<String, f64>>>,
}
fn one() -> usize {
    1
}

#[derive(Serialize)]
struct Window {
    from: usize,
    through: usize,
}
fn windows(ticks: impl IntoIterator<Item = usize>) -> Vec<Window> {
    let mut result: Vec<Window> = vec![];
    for tick in ticks {
        match result.last_mut() {
            Some(w) if w.through + 1 == tick => w.through = tick,
            _ => result.push(Window {
                from: tick,
                through: tick,
            }),
        }
    }
    result
}

#[derive(Serialize)]
struct Outcome {
    ticks: u64,
    status: &'static str,
    score: i64,
    hit: Option<u64>,
}
fn trial(
    scene: &Scene,
    game: &Game,
    tape: &Tape,
    rule: Option<usize>,
    start: usize,
    hold: usize,
) -> Result<Outcome, String> {
    let mut session = Session::new(scene, game, tape.len())?;
    let pressed = start..start + hold;
    for (i, &(axes, action)) in tape.0.iter().enumerate() {
        if i + 1 == start {
            session.events.watch_rule = rule;
        }
        session.step(axes, action || pressed.contains(&(i + 1)))?;
        if session.status != "playing" {
            break;
        }
    }
    let hit = if rule.is_some() {
        session.events.fired
    } else if session.status == "won" && session.tick >= start as u64 {
        Some(session.tick)
    } else {
        None
    };
    Ok(Outcome {
        ticks: session.tick,
        status: session.status,
        score: session.state.score,
        hit,
    })
}

fn remove_press(tape: &mut Tape, press: Option<usize>) -> Result<(), String> {
    let mut count = 0;
    let mut down = false;
    for (_, action) in &mut tape.0 {
        if *action && !down {
            count += 1;
        }
        down = *action;
        if count == press.unwrap_or(1) {
            *action = false;
        }
    }
    if press == Some(0) || press.is_some_and(|p| p > count) {
        return Err("Unknown action press".into());
    }
    if press.is_none() && count > 1 {
        return Err("Select which press to replace".into());
    }
    Ok(())
}

pub(crate) fn search(source: Value, args: &Value) -> Result<Value, String> {
    let Search {
        inputs,
        from,
        through,
        hold,
        press,
        rule,
        substeps,
        backends,
        payloads,
    } = Search::deserialize(args).map_err(|e| e.to_string())?;
    if backends.len() > 2 || backends.iter().any(|b| b != "native") {
        return Err("Rust timing search supports only the native backend".into());
    }
    if substeps.len() > 8 || substeps.iter().any(|v| !(1..=8).contains(v)) || payloads.len() > 8 {
        return Err("Expected up to 8 payloads and 8 substep counts in 1..8".into());
    }
    let mut tape = Tape::parse(inputs)?;
    let length = tape.0.len();
    if from == 0 || through < from || through > length || hold == 0 || hold > length - through + 1 {
        return Err("Action range must fit the recording".into());
    }
    if through - from >= 256 {
        return Err("Action range exceeds 256 candidates".into());
    }
    remove_press(&mut tape, press)?;
    // Leave one released tick on each side of a separate button press.
    let (conflicts, starts): (Vec<_>, Vec<_>) = (from..=through).partition(|&start| {
        tape.0[start.saturating_sub(2)..(start + hold).min(length)]
            .iter()
            .any(|v| v.1)
    });
    let (mut scene, game) = load(source)?;
    if rule.is_some_and(|i| i >= game.rules.len()) {
        return Err("Unknown game rule".into());
    }
    let config = &scene.physics.as_ref().ok_or("Expected physics")?.0;
    let mut resolutions = vec![config.substeps];
    for n in substeps {
        if !resolutions.contains(&n) {
            resolutions.push(n);
        }
    }
    let ticks = (through - from + 2) * length * (payloads.len() + 1);
    if ticks * resolutions.len() > 240000 {
        return Err("Action search exceeds 240000 replay ticks".into());
    }
    let bodies = config.bodies.len() as u64;
    let total_substeps = resolutions.iter().map(|&v| u64::from(v)).sum::<u64>();
    if (ticks as u64) * total_substeps * bodies * bodies > 100_000_000 {
        return Err(
            "Action search exceeds body-pair budget. Narrow the range or reduce substeps.".into(),
        );
    }
    for Object(payload) in &payloads {
        for (id, &mass) in payload {
            if mass <= 0.
                || !config
                    .bodies
                    .get(id)
                    .is_some_and(|body| body.kind == "dynamic")
            {
                return Err(format!(
                    "Mass override requires a dynamic body and positive kg: {id}"
                ));
            }
        }
    }
    let mut common = starts.clone();
    let mut levels = vec![];
    // Mutate only the private parsed scene between trials. Each trial gets a fresh world.
    for payload in std::iter::once(None).chain(payloads.iter().map(|m| Some(&m.0))) {
        let mut previous = vec![];
        if let Some(masses) = payload {
            for (id, &mass) in masses {
                let body = scene
                    .physics
                    .as_mut()
                    .unwrap()
                    .0
                    .bodies
                    .get_mut(id)
                    .unwrap();
                previous.push((id, body.mass.replace(mass)));
            }
        }
        for &resolution in &resolutions {
            scene.physics.as_mut().unwrap().0.substeps = resolution;
            let baseline = trial(&scene, &game, &tape, rule, 1, 0)?;
            let mut hits = BTreeMap::new();
            for &start in &starts {
                let outcome = trial(&scene, &game, &tape, rule, start, hold)?;
                if outcome.hit.is_some() {
                    hits.insert(start, outcome);
                }
            }
            common.retain(|tick| hits.contains_key(tick));
            let mut level = json!({"backend":"native","substeps":resolution,"baseline":baseline,"successful":windows(hits.keys().copied())});
            if let Some(masses) = payload {
                level["massesKg"] = json!(masses);
            }
            levels.push((level, hits));
        }
        for (id, mass) in previous {
            scene
                .physics
                .as_mut()
                .unwrap()
                .0
                .bodies
                .get_mut(id)
                .unwrap()
                .mass = mass;
        }
    }
    let shared = windows(common);
    // Keep the earliest interval when several are equally wide.
    let selected = shared
        .iter()
        .rev()
        .max_by_key(|w| w.through - w.from)
        .map(|w| (w.from + w.through) / 2);
    let replay = if let Some(start) = selected {
        for (_, action) in &mut tape.0[start - 1..start - 1 + hold] {
            *action = true;
        }
        tape.snapshot(tape.len())?
    } else {
        Value::Null
    };
    let levels: Vec<_> = levels
        .into_iter()
        .map(|(mut level, hits)| {
            level["selected"] = json!(selected.and_then(|t| hits.get(&t)));
            level
        })
        .collect();
    Ok(
        json!({"shared":shared,"conflicts":windows(conflicts),"tested":starts.len(),"levels":levels,"selected":selected,"replay":replay}),
    )
}
