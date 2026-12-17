//! Replay searches change one timing decision while preserving the other controls.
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

const MAX_TRIAL_TICKS: usize = 240_000;
const MAX_PAIR_STEPS: u64 = 100_000_000;
const MAX_CANDIDATES: usize = 256;

fn check_budget(ticks: usize, resolutions: &[u8], bodies: usize) -> Result<(), String> {
    if ticks * resolutions.len() > MAX_TRIAL_TICKS {
        return Err("Action search exceeds 240000 replay ticks".into());
    }
    let substeps = resolutions.iter().map(|&v| u64::from(v)).sum::<u64>();
    if (ticks as u64) * substeps * (bodies as u64).pow(2) > MAX_PAIR_STEPS {
        return Err(
            "Action search exceeds body-pair budget. Narrow the range or reduce substeps.".into(),
        );
    }
    Ok(())
}

#[cfg(feature = "web-export")]
pub(super) fn nearest(source: Value, inputs: &Value, mode: &str) -> Result<Value, String> {
    let turns = match mode {
        "turn" => true,
        "nearest" => false,
        _ => return Err("Expected retime nearest, turn or explicit options".into()),
    };
    let mut tape = Tape::parse(serde_json::from_value(inputs.clone()).map_err(|e| e.to_string())?)?;
    let (scene, game) = load(source)?;
    let config = &scene.physics.as_ref().ok_or("Expected physics")?.0;
    let n = tape.0.len();
    let budget = |count| check_budget(count * n, &[config.substeps], config.bodies.len());
    budget(1)?;
    let original = trial(&scene, &game, &tape, None, 1, 0)?;
    if original.hit.is_some() {
        return Ok(json!({"timing":{"tested":0,"shift":0},"replay":{"inputs":inputs}}));
    }

    // An action is a held interval. A turn is a zero-width boundary
    // between two constant direction runs, independent of button changes.
    let mut runs = Vec::new();
    if turns {
        for (i, pair) in tape.0.windows(2).enumerate() {
            if pair[0].0 != pair[1].0 {
                runs.push(i + 1..i + 1);
            }
        }
        if runs.is_empty() {
            return Err("No recorded direction change to move".into());
        }
    } else {
        let mut i = 0;
        while i < n {
            if !tape.0[i].1 {
                i += 1;
                continue;
            }
            let start = i;
            while i < n && tape.0[i].1 {
                i += 1;
            }
            runs.push(start..i);
        }
        if runs.is_empty() {
            return Err("No recorded action press to move".into());
        }
    }
    let original_inputs = tape.0.clone();
    let field = if turns { "turn" } else { "press" };
    let mut tested = 0;
    // Increasing displacement proves minimality even when the budget only
    // covers a prefix. Never merge two presses or swap their order.
    for distance in 1..n {
        let before = tested;
        for (index, run) in runs.iter().enumerate() {
            let left = if index == 0 {
                usize::from(turns)
            } else {
                runs[index - 1].end + 1
            };
            let right = runs
                .get(index + 1)
                .map_or(n - usize::from(turns), |next| next.start - 1);
            for start in [run.start.checked_sub(distance), Some(run.start + distance)]
                .into_iter()
                .flatten()
            {
                if start < left || start + run.len() > right {
                    continue;
                }
                if tested >= MAX_CANDIDATES || budget(tested + 2).is_err() {
                    return Err(format!("Nearest search budget exhausted after {tested} candidates at shift {distance}. Try a shorter recording."));
                }
                tested += 1;
                tape.0.copy_from_slice(&original_inputs);
                if turns {
                    // Extending either neighbor leaves at least one tick of
                    // every direction. Buttons stay at their absolute ticks.
                    let axes = original_inputs[if start < run.start {
                        run.start
                    } else {
                        run.start - 1
                    }]
                    .0;
                    for (direction, _) in &mut tape.0[start.min(run.start)..start.max(run.start)] {
                        *direction = axes;
                    }
                } else {
                    for (_, action) in &mut tape.0[run.clone()] {
                        *action = false;
                    }
                    for (_, action) in &mut tape.0[start..start + run.len()] {
                        *action = true;
                    }
                }
                let result = trial(&scene, &game, &tape, None, start + 1, 0)?;
                if result.hit.is_some() {
                    let mut timing = json!({(field):index+1,"original":run.start+1,"selected":start+1,
                        "shift":start as i64-run.start as i64,"tested":tested});
                    if !turns {
                        timing["hold"] = json!(run.len());
                    }
                    return Ok(json!({"timing":timing,"replay":tape.snapshot(tape.len())?}));
                }
            }
        }
        // Legal start positions for each press form one continuous interval.
        if tested == before {
            break;
        }
    }
    Err(format!(
        "No winning single-{field} shift among {tested} candidates"
    ))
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
    if through - from >= MAX_CANDIDATES {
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
    check_budget(ticks, &resolutions, config.bodies.len())?;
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

#[cfg(all(test, feature = "web-export"))]
mod tests {
    use super::*;

    fn prism() -> (Value, Value) {
        let scene =
            serde_json::from_str(include_str!("../../../../../examples/prism-lock.json")).unwrap();
        let mut tape: Value = serde_json::from_str(include_str!(
            "../../../../../examples/replays/prism-lock.json"
        ))
        .unwrap();
        (scene, tape["inputs"].take())
    }

    #[test]
    fn nearest_preserves_wins_and_recovers_either_press() {
        let (scene, inputs) = prism();
        let kept = nearest(scene.clone(), &inputs, "nearest").unwrap();
        assert_eq!(kept["timing"], json!({"tested":0,"shift":0}));
        assert_eq!(kept["replay"]["inputs"], inputs);
        for (name, position, press, original, selected) in
            [("coral", -12, 1, 121, 135), ("foam", 15, 2, 347, 336)]
        {
            let mut changed = scene.clone();
            changed["instances"][name]["position"][0] = json!(position);
            let recovered = nearest(changed.clone(), &inputs, "nearest").unwrap();
            let timing = &recovered["timing"];
            assert_eq!(timing["press"], press);
            assert_eq!(timing["original"], original);
            assert_eq!(timing["selected"], selected);
            assert_eq!(timing["shift"], selected - original);
            let outcome = super::super::play(changed, &recovered["replay"]).unwrap();
            assert_eq!(outcome["status"], "won");
            let track =
                Tape::parse(serde_json::from_value(recovered["replay"]["inputs"].clone()).unwrap())
                    .unwrap();
            assert_eq!(track.len(), 468);
            for (i, (axes, action)) in track.0.iter().enumerate() {
                assert_eq!(*axes, [1., 0.]);
                let tick = i as i32 + 1;
                assert_eq!(
                    *action,
                    tick == selected || tick == if press == 1 { 347 } else { 121 }
                );
            }
        }
    }

    #[test]
    fn turn_preserves_buttons_and_breaks_equal_distance_ties() {
        let mut scene: Value =
            serde_json::from_str(include_str!("../../../../../examples/switchline.json")).unwrap();
        scene["parts"]["hazard1"]["position"][1] = json!(-0.5);
        let inputs = json!([
            {"x":1,"y":0,"ticks":75},
            {"x":1,"y":0,"ticks":10,"action":true},
            {"x":0,"y":1,"ticks":90},
            {"x":1,"y":0,"ticks":90},
            {"x":0,"y":-1,"ticks":90},
            {"x":1,"y":0,"ticks":60}
        ]);
        let result = nearest(scene.clone(), &inputs, "turn").unwrap();
        assert_eq!(
            result["timing"],
            json!({"turn":1,"original":86,"selected":70,"shift":-16,"tested":121})
        );
        let fixed =
            Tape::parse(serde_json::from_value(result["replay"]["inputs"].clone()).unwrap())
                .unwrap();
        let original = Tape::parse(serde_json::from_value(inputs).unwrap()).unwrap();
        assert_eq!(fixed.len(), original.len());
        for (i, (&(axes, button), &(prior, old_button))) in
            fixed.0.iter().zip(&original.0).enumerate()
        {
            assert_eq!(button, old_button);
            assert_eq!(
                axes,
                if (69..85).contains(&i) {
                    [0., 1.]
                } else {
                    prior
                }
            );
        }
        assert!(nearest(scene, &json!([{"ticks":10,"x":1,"y":0}]), "turn")
            .unwrap_err()
            .contains("No recorded direction"));
    }

    #[test]
    fn nearest_distinguishes_exhaustion_from_impossibility() {
        let (scene, _) = prism();
        let idle = json!({"ticks":1,"x":0,"y":0});
        let press = json!({"ticks":1,"x":0,"y":0,"action":true});
        for (inputs, reason) in [
            (json!([idle]), "No recorded action"),
            (json!([press, idle, press]), "among 0 candidates"),
            (json!([idle, press, idle]), "among 2 candidates"),
            (json!([press,{"ticks":600,"x":0,"y":0}]), "budget exhausted"),
        ] {
            assert!(nearest(scene.clone(), &inputs, "nearest")
                .unwrap_err()
                .contains(reason));
        }
    }
}
