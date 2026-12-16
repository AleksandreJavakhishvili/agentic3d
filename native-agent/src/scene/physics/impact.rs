//! Match solved contacts independently of pose sampling and timeline paging.
use super::{json, present, BTreeMap, Deserialize, Object, Value, World};
use agentic3d_rigid::world::Impact;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(super) struct Bounds {
    #[serde(default)]
    min_closing_mm_s: f64,
    #[serde(default, deserialize_with = "present")]
    max_closing_mm_s: Option<f64>,
    #[serde(default)]
    min_normal_impulse_kg_mm_s: f64,
    #[serde(default, deserialize_with = "present")]
    max_normal_impulse_kg_mm_s: Option<f64>,
}
impl Bounds {
    fn matches(&self, speed: f64, load: f64) -> bool {
        speed >= self.min_closing_mm_s
            && load >= self.min_normal_impulse_kg_mm_s
            && self.max_closing_mm_s.is_none_or(|m| speed <= m)
            && self.max_normal_impulse_kg_mm_s.is_none_or(|m| load <= m)
    }
    fn validate(&self) -> Result<(), String> {
        if self.min_closing_mm_s < 0.
            || self.min_normal_impulse_kg_mm_s < 0.
            || !self.matches(self.min_closing_mm_s, self.min_normal_impulse_kg_mm_s)
        {
            return Err("Expected ordered nonnegative impact bounds".into());
        }
        Ok(())
    }
}
fn limit() -> usize {
    100
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Options {
    #[serde(default, deserialize_with = "present")]
    pair: Option<[String; 2]>,
    #[serde(default)]
    offset: usize,
    #[serde(default = "limit")]
    limit: usize,
    #[serde(flatten)]
    bounds: Bounds,
}
pub(crate) fn schema() -> Value {
    let bound = json!({"type":"number","minimum":0});
    json!({"type":"object","additionalProperties":false,"properties":{
        "pair":{"type":"array","minItems":2,"maxItems":2,"uniqueItems":true,"items":{"type":"string"}},
        "minClosingMmS":bound,"maxClosingMmS":bound,"minNormalImpulseKgMmS":bound,"maxNormalImpulseKgMmS":bound,
        "offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":1000,"default":100}
    }})
}

struct Log {
    options: Options,
    pair: Option<[usize; 2]>,
    total: usize,
    events: Vec<Value>,
}

#[derive(Clone, Copy)]
pub(super) struct Hit {
    tick: u64,
    substep: u8,
    fraction: f64,
    seconds: f64,
    impact: Impact,
}
impl Hit {
    pub fn json(&self, names: &[&str]) -> Value {
        let hit = self.impact;
        let pair = hit.pair.map(|i| names[i]);
        json!({"tick":self.tick,"substep":self.substep,"subdivision":hit.subdivision,
            "fraction":self.fraction,"seconds":self.seconds,"pair":pair,"colliders":pair,
            "normal":hit.normal,"pointMm":hit.point,"impulseComponents":"full",
            "impulseKgMmS":hit.impulse,"normalImpulseKgMmS":hit.normal_impulse,
            "closingMmS":hit.closing,"points":hit.points})
    }
}

#[derive(Default)]
pub(super) struct Recorder {
    rules: BTreeMap<[usize; 2], Vec<(usize, Bounds)>>,
    pub hits: BTreeMap<usize, Hit>,
    log: Option<Log>,
}
impl Recorder {
    pub fn bind(
        &mut self,
        index: usize,
        mut pair: [usize; 2],
        bounds: Bounds,
    ) -> Result<(), String> {
        bounds.validate()?;
        pair.sort();
        self.rules.entry(pair).or_default().push((index, bounds));
        Ok(())
    }
    pub fn start(&mut self, value: &Value, names: &[&str]) -> Result<(), String> {
        let Object(options) = Object::<Options>::deserialize(value).map_err(|e| e.to_string())?;
        options.bounds.validate()?;
        if !(1..=1000).contains(&options.limit) {
            return Err("Expected impact limit 1..1000".into());
        }
        let pair = if let Some([a, b]) = &options.pair {
            let id = |name: &str| {
                names
                    .iter()
                    .position(|&n| n == name)
                    .ok_or_else(|| format!("Unknown impact body {name}"))
            };
            if a == b {
                return Err("Expected distinct impact bodies".into());
            }
            let mut ids = [id(a)?, id(b)?];
            ids.sort();
            Some(ids)
        } else {
            None
        };
        self.log = Some(Log {
            options,
            pair,
            total: 0,
            events: vec![],
        });
        Ok(())
    }
    fn record(&mut self, hit: Hit, names: &[&str]) {
        let impact = hit.impact;
        let mut pair = impact.pair;
        pair.sort();
        let passes = |b: &Bounds| b.matches(impact.closing, impact.normal_impulse);
        if let Some(rules) = self.rules.get(&pair) {
            for &(index, bounds) in rules {
                if passes(&bounds) {
                    self.hits.entry(index).or_insert(hit);
                }
            }
        }
        if let Some(log) = &mut self.log {
            if log.pair.is_none_or(|p| p == pair) && passes(&log.options.bounds) {
                if log.total >= log.options.offset && log.events.len() < log.options.limit {
                    log.events.push(hit.json(names));
                }
                log.total += 1;
            }
        }
    }
    pub fn finish(&mut self, report: &mut Value) {
        if let Some(log) = self.log.take() {
            let next = log.options.offset.saturating_add(log.events.len());
            report["impactLog"] = json!({"events":log.events,"total":log.total,"nextOffset":(next<log.total).then_some(next)});
        }
    }
}

impl super::Run<'_> {
    pub(super) fn step_interval(
        &mut self,
        tick: u64,
        local: u8,
        left: f64,
        right: f64,
    ) -> Result<(), &'static str> {
        let n = self.names.len();
        let duration = self.h * (right - left);
        let observe = |w: &World, fraction| {
            super::budget(w, n)?;
            self.sensors
                .sample(w, local + 1, right == 1. && fraction == 1.)
        };
        if self.impacts.rules.is_empty() && self.impacts.log.is_none() {
            return self.world.step_observed(duration, observe);
        }
        let count = self.config.substeps;
        let index = (tick - 1) * u64::from(count) + u64::from(local);
        self.world.step_reporting(
            duration,
            observe,
            Some(&mut |impact| {
                let within = left + (right - left) * impact.within;
                let fraction = (f64::from(local) + within) / f64::from(count);
                let seconds = (index as f64 + within) * self.h;
                self.impacts.record(
                    Hit {
                        tick,
                        substep: local + 1,
                        fraction,
                        seconds,
                        impact,
                    },
                    &self.names,
                );
            }),
        )
    }
}
