//! Opt-in replay observations. Collect decisions at the source, before the
//! desktop event ring can drop them, and materialize only the requested page.
use super::{json, present, Decision, Deserialize, Object, Session, Value};
use crate::scene::world_pose;

const EVENTS: &[&str] = &[
    "enter",
    "exit",
    "action",
    "contact",
    "timer",
    "score",
    "reset",
    "impulse",
    "force",
    "enabled",
    "disabled",
    "collisions",
    "won",
    "lost",
];
const DECISIONS: &[&str] = &["fired", "once", "minScore", "touching"];

pub(crate) fn schema() -> Value {
    let name = json!({"type":"string","minLength":1,"maxLength":64});
    json!({"type":"object","additionalProperties":false,"not":{"required":["stride","sampleTicks"]},"properties":{
        "impactLog":super::super::impact::schema(),
        "sampleTicks":{"type":"array","minItems":1,"maxItems":4096,"items":{"type":"integer","minimum":0,"maximum":10000}},
        "watch":{"type":"array","minItems":1,"maxItems":16,"items":name},
        "stride":{"type":"integer","minimum":1,"default":30},
        "offset":{"type":"integer","minimum":0,"default":0},
        "limit":{"type":"integer","minimum":1,"maximum":2048,"default":256},
        "stop":{"oneOf":[
            super::super::walking_stop_schema(),
            {"type":"object","additionalProperties":false,"properties":{"kind":{"const":"sensor"},"entity":name,"other":name,"phase":{"enum":["begin","end"]}},"required":["kind","entity","other","phase"]},
            {"type":"object","additionalProperties":false,"properties":{"kind":{"const":"event"},"type":{"enum":EVENTS},"entity":name},"required":["kind","type"]},
            {"type":"object","additionalProperties":false,"properties":{"kind":{"const":"rule"},"index":{"type":"integer","minimum":0},"decision":{"enum":DECISIONS,"default":"fired"}},"required":["kind","index"]}
        ]}
    }})
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Stop {
    Sensor {
        entity: String,
        other: String,
        phase: String,
    },
    Event {
        r#type: String,
        #[serde(default, deserialize_with = "present")]
        entity: Option<String>,
    },
    Rule {
        index: usize,
        #[serde(default = "fired")]
        decision: String,
    },
    #[serde(untagged)]
    Walking(super::super::Stop),
}
fn fired() -> String {
    "fired".into()
}
fn stride() -> u64 {
    30
}
fn limit() -> usize {
    256
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Options {
    #[serde(default, rename = "impactLog", deserialize_with = "present")]
    impact_log: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    watch: Option<Vec<String>>,
    #[serde(default, rename = "sampleTicks", deserialize_with = "present")]
    ticks: Option<Vec<u64>>,
    #[serde(default = "stride")]
    stride: u64,
    #[serde(default)]
    offset: usize,
    #[serde(default = "limit")]
    limit: usize,
    #[serde(default, deserialize_with = "present")]
    stop: Option<Stop>,
}

pub(super) struct Trace {
    options: Options,
    watch: Vec<String>,
    counts: Vec<[u64; 4]>,
    count: usize,
    timeline: Vec<Value>,
    breakpoint: Option<Value>,
    samples: Vec<Value>,
    sensor_records: usize,
}

impl Trace {
    pub fn new(value: &Value, s: &mut Session, steps: u64) -> Result<Self, String> {
        let Object(mut options): Object<Options> =
            serde_json::from_value(value.clone()).map_err(|e| e.to_string())?;
        if let Some(log) = options.impact_log.take() {
            s.run.impacts.start(&log, &s.run.names)?;
        }
        let mut watch = options
            .watch
            .take()
            .unwrap_or_else(|| vec![s.game.player.clone()]);
        if !(1..=16).contains(&watch.len())
            || options.stride == 0
            || !(1..=2048).contains(&options.limit)
        {
            return Err("Expected 1..16 watched objects, positive stride and limit 1..2048".into());
        }
        let mut names = std::collections::BTreeSet::new();
        watch.retain(|id| names.insert(id.clone()));
        let sample_count = if let Some(ticks) = &mut options.ticks {
            if value.get("stride").is_some()
                || !(1..=4096).contains(&ticks.len())
                || ticks.iter().any(|t| *t > steps)
            {
                return Err("Provide stride or 1..4096 sampleTicks within the recording".into());
            }
            ticks.extend([0, steps]);
            ticks.sort_unstable();
            ticks.dedup();
            ticks.len() as u64
        } else {
            steps.div_ceil(options.stride) + 1
        };
        if sample_count * watch.len() as u64 > 4096 {
            return Err("Too many watched poses, increase stride".into());
        }
        for id in &watch {
            if !s.scene.parts.contains_key(id) {
                return Err(format!("Unknown watched object {id}"));
            }
        }
        match &options.stop {
            Some(Stop::Walking(watch)) => watch.validate(&s.run)?,
            Some(Stop::Sensor {
                entity,
                other,
                phase,
            }) if !matches!(phase.as_str(), "begin" | "end")
                || !s.run.config.bodies.get(entity).is_some_and(|b| b.sensor)
                || !s.run.config.bodies.get(other).is_some_and(|b| !b.sensor) =>
            {
                return Err("Expected rigid sensor, nonsensor body and begin or end phase".into())
            }
            Some(Stop::Event { r#type, entity })
                if !EVENTS.contains(&r#type.as_str())
                    || entity
                        .as_ref()
                        .is_some_and(|id| !s.scene.parts.contains_key(id)) =>
            {
                return Err("Unknown stop event or entity".into())
            }
            Some(Stop::Rule { index, decision })
                if *index >= s.game.rules.len() || !DECISIONS.contains(&decision.as_str()) =>
            {
                return Err("Unknown stop rule or decision".into())
            }
            _ => {}
        }
        let mut trace = Self {
            options,
            watch,
            counts: vec![[0; 4]; s.game.rules.len()],
            count: 0,
            timeline: vec![],
            breakpoint: None,
            samples: vec![],
            sensor_records: 0,
        };
        trace.sample(s)?;
        Ok(trace)
    }
    fn record(&mut self, matched: bool, make: impl FnOnce() -> Value) {
        let capture = self.count >= self.options.offset && self.timeline.len() < self.options.limit;
        self.count += 1;
        let stop = matched && self.breakpoint.is_none();
        if capture || stop {
            let entry = make();
            if stop {
                self.breakpoint = Some(entry.clone());
            }
            if capture {
                self.timeline.push(entry);
            }
        }
    }
    pub fn event(&mut self, tick: u64, kind: &str, entity: &str, other: Option<&str>) {
        let matched = matches!(
            &self.options.stop,
            Some(Stop::Event { r#type, entity: id }) if r#type == kind
                && id.as_deref().is_none_or(|v| v == entity || Some(v) == other)
        );
        self.record(matched, || {
            let mut e = super::event(tick, kind, entity, other);
            e["kind"] = json!("event");
            e
        });
    }
    pub fn rule(
        &mut self,
        tick: u64,
        index: usize,
        result: Decision,
        impact: Option<&super::super::impact::Hit>,
        observation: Option<(&str, Value)>,
        names: &[&str],
    ) {
        let slot = match result {
            Decision::Fired => 0,
            Decision::Once => 1,
            Decision::MinScore => 2,
            Decision::Touching => 3,
        };
        let decision = DECISIONS[slot];
        self.counts[index][slot] += 1;
        let matched = matches!(
            &self.options.stop,
            Some(Stop::Rule { index: i, decision: d }) if *i == index && d == decision
        );
        self.record(matched, || {
            let mut item = json!({"kind":"rule","tick":tick,"index":index,"decision":decision});
            if let Some((field, hit)) = observation {
                item[field] = hit;
            }
            if let Some(hit) = impact {
                item["impact"] = hit.json(names);
            }
            item
        });
    }
    fn sample(&mut self, s: &Session) -> Result<(), String> {
        let mut poses = super::super::body_poses(&s.run.names, &s.run.world);
        let hidden = s.hidden();
        let mut objects = json!({});
        for name in &self.watch {
            let pose = world_pose(name, &s.scene.parts, &mut poses)?;
            objects[name] = json!({"matrix":pose.matrix(s.scene.parts[name].dimensions),"visible":!hidden.contains(name.as_str())});
            if let Some(layers) = s.overrides.get(name.as_str()) {
                objects[name]["collidesWith"] = json!(layers);
            }
        }
        let mut sample =
            json!({"tick":s.tick,"status":s.status,"score":s.state.score,"objects":objects});
        s.report_camera(&mut sample);
        self.sensor_records += s.run.sensors.overlaps().len() + s.run.sensors.events().len();
        if self.sensor_records > 20000 {
            return Err("Sensor output budget exceeded. Increase stride.".into());
        }
        s.run.report_observations(&mut sample);
        self.samples.push(sample);
        Ok(())
    }
    pub fn after_step(&mut self, s: &Session, steps: u64) -> Result<bool, String> {
        if let Some(Stop::Walking(watch)) = &self.options.stop {
            self.breakpoint = watch.breakpoint(&s.run, s.tick);
        }
        if let Some(Stop::Sensor {
            entity,
            other,
            phase,
        }) = &self.options.stop
        {
            if let Some((_, _, _, substep)) =
                s.run.sensors.events().iter().find(|&&(a, b, begin, _)| {
                    s.run.names[a] == entity
                        && s.run.names[b] == other
                        && begin == (phase == "begin")
                })
            {
                self.breakpoint = Some(
                    json!({"kind":"sensor","entity":entity,"other":other,"phase":phase,"tick":s.tick,"substep":substep}),
                );
            }
        }
        let end = s.tick == steps || s.status != "playing" || self.breakpoint.is_some();
        let due = self.options.ticks.as_ref().map_or_else(
            || s.tick % self.options.stride == 0,
            |ticks| ticks.binary_search(&s.tick).is_ok(),
        );
        if end || due {
            self.sample(s)?;
        }
        Ok(end)
    }
    pub fn finish(self, dt: f64) -> Value {
        let rules: Vec<_> = self
            .counts
            .iter()
            .enumerate()
            .map(|(index, counts)| {
                let mut rule = json!({"index":index,"probe":0});
                for (name, count) in DECISIONS.iter().zip(counts) {
                    rule[*name] = json!(count);
                }
                rule
            })
            .collect();
        let next = self.options.offset.saturating_add(self.options.limit);
        json!({
            "backend":"agentic3d-rigid-v2", "dt":dt,
            "samples":self.samples, "rules":rules, "timeline":self.timeline,
            "count":self.count, "nextOffset":(next<self.count).then_some(next),
            "breakpoint":self.breakpoint
        })
    }
}
