//! Exact controls consumed at each fixed tick. Keep the future while seeking,
//! then replace it on the first successful live step from an earlier tick.
#[cfg(any(feature = "desktop", target_arch = "wasm32", test))]
use super::Session;
use super::{duration, json, Axes, Object, Value};

const LIMIT: usize = 10_000;
pub(super) type Input = ([f64; 2], bool);

#[derive(Default)]
pub(super) struct Tape(pub(super) Vec<Input>);

impl Tape {
    pub fn parse(inputs: Vec<Object<Axes>>) -> Result<Self, String> {
        let steps = duration(&inputs)?;
        if !(1..=LIMIT as u64).contains(&steps) {
            return Err("Expected 1..10000 ticks".into());
        }
        let mut tape = Vec::with_capacity(steps as usize);
        for Object(input) in inputs {
            tape.resize(
                tape.len() + input.ticks as usize,
                (input.axes()?, input.action),
            );
        }
        Ok(Self(tape))
    }
    pub fn len(&self) -> u64 {
        self.0.len() as u64
    }
    #[cfg(target_arch = "wasm32")]
    pub fn trim(&mut self, tick: u64) {
        self.0.truncate(tick as usize);
    }
    #[cfg(feature = "desktop")]
    pub fn get(&self, tick: u64) -> Option<Input> {
        self.0.get(tick as usize).copied()
    }

    #[cfg(any(feature = "desktop", target_arch = "wasm32", test))]
    pub fn step(&mut self, s: &mut Session, axes: [f64; 2], action: bool) -> Result<(), String> {
        let before = s.tick;
        s.step(axes, action)?;
        if s.tick > before && before < LIMIT as u64 {
            self.0.truncate(before as usize);
            self.0.push((axes, action));
        }
        Ok(())
    }

    #[cfg(any(feature = "desktop", target_arch = "wasm32", test))]
    // Replaying from zero also restores solver caches, pressed keys, spent
    // rules, camera tracking and pending timed forces. Commit only on success.
    pub fn seek(&self, s: &mut Session, tick: u64) -> Result<(), String> {
        if tick > self.len() {
            return Err("Tick exceeds recorded inputs".into());
        }
        let mut next = Session::new(s.scene, s.game, tick.max(1))?;
        for &(axes, action) in &self.0[..tick as usize] {
            next.step(axes, action)?;
            if next.status != "playing" {
                break;
            }
        }
        *s = next;
        Ok(())
    }
    pub fn snapshot(&self, tick: u64) -> Result<Value, String> {
        if tick > self.len() {
            return Err(
                "Recording limit reached. Seek to tick 10000 or earlier before saving.".into(),
            );
        }
        let mut inputs = vec![];
        let mut start = 0;
        while start < tick as usize {
            let input = self.0[start];
            let mut end = start + 1;
            while end < tick as usize && end - start < 600 && self.0[end] == input {
                end += 1;
            }
            let ([x, y], action) = input;
            let mut run = json!({"x":x,"y":y,"ticks":end-start});
            if action {
                run["action"] = json!(true);
            }
            inputs.push(run);
            start = end;
        }
        Ok(json!({"inputs":inputs}))
    }
}

#[cfg(test)]
mod tests {
    use super::super::{load, play};
    use super::*;
    #[test]
    fn seek_branch_and_replay() {
        let source: Value =
            serde_json::from_str(include_str!("../../../../../examples/orchard.json")).unwrap();
        let recording: Value =
            serde_json::from_str(include_str!("../../../../../examples/replays/orchard.json"))
                .unwrap();
        let (scene, game) = load(source.clone()).unwrap();
        let mut session = Session::new(&scene, &game, 1).unwrap();
        let mut tape =
            Tape::parse(serde_json::from_value(recording["inputs"].clone()).unwrap()).unwrap();
        tape.seek(&mut session, tape.len()).unwrap();
        assert_eq!(session.status, "won");
        assert_eq!(session.tick, 637);
        assert_eq!(tape.snapshot(637).unwrap()["inputs"][3]["ticks"], 87);
        let won = session.report();
        tape.seek(&mut session, 142).unwrap();
        assert_eq!(session.state.score, 0);
        tape.seek(&mut session, 143).unwrap();
        assert_eq!(session.state.score, 1);
        assert!(session.hidden().contains("door"));
        tape.seek(&mut session, 552).unwrap();
        for _ in 552..637 {
            tape.step(&mut session, [0., -1.], true).unwrap();
        }
        assert_eq!(session.report(), won);
        tape.seek(&mut session, 142).unwrap();
        for _ in 0..15 {
            tape.step(&mut session, [-0.5, 0.], false).unwrap();
        }
        assert_eq!(tape.len(), 157);
        let branch = session.report();
        assert!(tape.seek(&mut session, 637).is_err());
        assert_eq!(session.report(), branch);
        assert_eq!(play(source, &tape.snapshot(157).unwrap()).unwrap(), branch);
        tape.seek(&mut session, 0).unwrap();
        assert_eq!(session.tick, 0);
        assert!(session.hidden().is_empty());
    }
    #[test]
    fn bounded_runs_preserve_edges_and_prefixes() {
        let mut tape = Tape(vec![([1., -0.5], false); LIMIT]);
        tape.0[601].1 = true;
        let snapshot = tape.snapshot(604).unwrap();
        let inputs = &snapshot["inputs"];
        assert_eq!(inputs[0]["ticks"], 600);
        assert_eq!(inputs[1]["ticks"], 1);
        assert_eq!(inputs[2]["action"], true);
        assert_eq!(inputs[3]["ticks"], 2);
        assert_eq!(
            Tape::parse(serde_json::from_value(inputs.clone()).unwrap())
                .unwrap()
                .0,
            tape.0[..604]
        );
        assert!(tape.snapshot(10001).is_err());
        assert_eq!(tape.snapshot(0).unwrap(), json!({"inputs":[]}));
    }
}
