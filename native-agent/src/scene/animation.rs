//! Authored seconds, playback delays and local tracks for v1 rigid scenes.
use super::{parse, present, Object, Scene, Vector};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn objects<'de, T: serde::Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Vec<T>, D::Error> {
    Ok(Vec::<Object<T>>::deserialize(d)?
        .into_iter()
        .map(|o| o.0)
        .collect())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Clip {
    pub duration: f64,
    #[serde(default, rename = "loop")]
    pub(super) repeat: bool,
    #[serde(default, deserialize_with = "present")]
    timing: Option<Object<Timing>>,
    #[serde(deserialize_with = "objects")]
    pub tracks: Vec<Track>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Timing {
    source_duration: f64,
    #[serde(deserialize_with = "objects")]
    delays: Vec<Delay>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Delay {
    start: f64,
    end: f64,
    extra: f64,
}
fn smoother(u: f64) -> f64 {
    u * u * u * (10. + u * (6. * u - 15.))
}
impl Delay {
    fn apply(&self, t: f64) -> f64 {
        if t <= self.start {
            return t;
        }
        if t >= self.end {
            return t + self.extra;
        }
        let x = (t - self.start) / (self.end - self.start);
        let s = smoother(x.min(1. - x));
        t + self.extra * if x <= 0.5 { s } else { 1. - s }
    }
}

#[derive(Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode {
    Step,
    #[default]
    Linear,
    Smoothstep,
    Smootherstep,
    Bspline,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Track {
    pub target: String,
    #[serde(default)]
    pub interpolation: Mode,
    #[serde(deserialize_with = "objects")]
    pub keys: Vec<Key>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Key {
    pub time: f64,
    pub value: Channel,
}
#[derive(Deserialize, Copy, Clone)]
#[serde(untagged)]
pub(super) enum Channel {
    Scalar(f64),
    Xyz(Vector),
}

impl Clip {
    pub fn validate(&self, scene: &Scene) -> Result<(), String> {
        if self.duration <= 0. || self.duration > 3600. || !(1..=256).contains(&self.tracks.len()) {
            return Err("Invalid duration or animation track count".into());
        }
        let mut limit = self.duration;
        if let Some(Object(clock)) = &self.timing {
            limit = clock.source_duration;
            let mut end = limit;
            if limit <= 0. || limit > 3600. || !(1..=8).contains(&clock.delays.len()) {
                return Err("Invalid source duration or delay count".into());
            }
            for d in &clock.delays {
                if d.start < 0. || d.start >= d.end || d.end > end || d.extra <= 0. {
                    return Err("Invalid timing delay".into());
                }
                end = d.apply(end);
            }
            if (end - self.duration).abs() > 1e-10 {
                return Err("Duration must include all delays".into());
            }
        }
        let mut seen = BTreeSet::new();
        let mut count = 0;
        for track in &self.tracks {
            let target = &track.target;
            let fields = target.split('.').collect::<Vec<_>>();
            let scalar = match fields.as_slice() {
                ["camera", "eye" | "target"] => None,
                ["camera", "span"] => Some(0.01..=10000.),
                ["camera", "aperture"] => Some(0.0..=10000.),
                ["camera", "focusDistance"] => Some(0.001..=40000.),
                ["exposure"] => Some(-8.0..=8.),
                ["parts", id, "position" | "rotation"] if scene.parts.contains_key(*id) => None,
                ["lights", id, "position"] if scene.lights.contains_key(*id) => None,
                ["lights", id, "power"] if scene.lights.contains_key(*id) => Some(0.0..=1e6),
                _ => return Err(format!("Invalid animation target {target}")),
            };
            let keys = &track.keys;
            count += keys.len();
            if !seen.insert(target) || !(1..=1024).contains(&keys.len()) || count > 16384 {
                return Err(format!("Duplicate track or invalid key count at {target}"));
            }
            let spline = track.interpolation == Mode::Bspline;
            if spline && (keys.len() < 2 || !matches!(fields.as_slice(), ["parts", _, "position"]))
            {
                return Err(format!("Invalid spline {target}"));
            }
            for (i, k) in keys.iter().enumerate() {
                let valid = match (&scalar, k.value) {
                    (Some(r), Channel::Scalar(x)) => r.contains(&x),
                    (None, Channel::Xyz(v)) => super::coordinates(v),
                    _ => false,
                };
                if !valid
                    || k.time < 0.
                    || k.time > limit
                    || (i > 0 && keys[i - 1].time >= k.time)
                    || (spline
                        && (k.time - keys[0].time - i as f64 * (keys[1].time - keys[0].time)).abs()
                            >= 1e-9)
                {
                    return Err(format!("Invalid key {i} at {target}"));
                }
            }
        }
        Ok(())
    }
    pub fn playback(&self, t: f64) -> f64 {
        self.timing.as_ref().map_or(t, |Object(clock)| {
            clock.delays.iter().fold(t, |v, d| d.apply(v))
        })
    }
    pub fn source(&self, t: f64) -> f64 {
        let Some(Object(clock)) = &self.timing else {
            return t;
        };
        if t >= self.duration {
            return clock.source_duration;
        }
        let mut lo = 0.;
        let mut hi = t.min(clock.source_duration);
        if self.playback(hi) == t {
            return hi;
        }
        // Keep the lower inverse so a step fires on its exact playback boundary.
        for _ in 0..64 {
            let mid = lo + (hi - lo) / 2.;
            if mid == lo || mid == hi {
                break;
            }
            if self.playback(mid) <= t {
                lo = mid
            } else {
                hi = mid
            }
        }
        lo
    }
    pub(super) fn time(&self, seconds: f64) -> f64 {
        self.source(if self.repeat {
            seconds % self.duration
        } else {
            seconds.min(self.duration)
        })
    }
    fn apply(&self, scene: &mut Value, seconds: f64) {
        let t = self.time(seconds);
        for track in &self.tracks {
            let mut dest = &mut *scene;
            for field in track.target.split('.') {
                dest = &mut dest[field];
            }
            *dest = match track.at(t) {
                Channel::Scalar(v) => json!(v),
                Channel::Xyz(v) => json!(v),
            }
        }
    }
}

pub(super) fn delta(a: f64, b: f64) -> f64 {
    let d = b - a;
    if d.abs() > 180. && d.abs() < 360. {
        d - d.signum() * 360.
    } else {
        d
    }
}
impl Key {
    pub fn xyz(&self) -> Vector {
        let Channel::Xyz(v) = self.value else {
            unreachable!("validated vector track")
        };
        v
    }
}
impl Track {
    fn spline(&self, t: f64) -> Vector {
        let keys = &self.keys;
        let last = keys.len() - 1;
        let x = (t - keys[0].time) * last as f64 / (keys[last].time - keys[0].time);
        let i = (x as usize).min(last - 1);
        let u = x - i as f64;
        let mut a = (1. - u).powi(3) / 6.;
        let mut b = (4. - 6. * u * u + 3. * u.powi(3)) / 6.;
        let mut d = u.powi(3) / 6.;
        let mut c = 1. - a - b - d;
        // Extrapolate phantom controls to interpolate the two endpoints.
        if i == 0 {
            b += 2. * a;
            c -= a;
            a = 0.
        }
        if i + 1 == last {
            c += 2. * d;
            b -= d;
            d = 0.
        }
        let mut v = [0.; 3];
        for (k, w) in [
            (i.saturating_sub(1), a),
            (i, b),
            (i + 1, c),
            ((i + 2).min(last), d),
        ] {
            for (x, y) in v.iter_mut().zip(keys[k].xyz()) {
                *x += w * y
            }
        }
        v
    }
    pub fn at(&self, t: f64) -> Channel {
        let keys = &self.keys;
        if t <= keys[0].time {
            return keys[0].value;
        }
        let i = keys.partition_point(|k| k.time < t);
        if i == keys.len() {
            return keys[i - 1].value;
        }
        if self.interpolation == Mode::Bspline {
            return Channel::Xyz(self.spline(t));
        }
        let (a, b) = (&keys[i - 1], &keys[i]);
        if t == b.time {
            return b.value;
        }
        let u = (t - a.time) / (b.time - a.time);
        let f = match self.interpolation {
            Mode::Step => 0.,
            Mode::Smoothstep => u * u * (3. - 2. * u),
            Mode::Smootherstep => smoother(u),
            _ => u,
        };
        match (a.value, b.value) {
            (Channel::Scalar(x), Channel::Scalar(y)) => Channel::Scalar(x + (y - x) * f),
            (Channel::Xyz(x), Channel::Xyz(y)) => Channel::Xyz(std::array::from_fn(|j| {
                if self.target.ends_with(".rotation") {
                    let v = x[j] + f * delta(x[j], y[j]);
                    if v.abs() > 10000. {
                        v % 360.
                    } else {
                        v
                    }
                } else {
                    x[j] + (y[j] - x[j]) * f
                }
            })),
            _ => unreachable!("validated key types"),
        }
    }
}

pub(crate) fn sample(scene: &mut Value, args: &Value) -> Result<(), String> {
    let time = args
        .get("time")
        .map_or(Some(0.), Value::as_f64)
        .filter(|t| *t >= 0.)
        .ok_or("Invalid time")?;
    let freeze = args
        .get("freeze")
        .map_or(Some(false), Value::as_bool)
        .ok_or("Invalid freeze")?;
    if freeze && time > 60. {
        return Err("Freeze time exceeds 60 seconds".into());
    }
    if scene.get("animation").is_none() {
        return Ok(());
    }
    if let Some(clip) = parse(&scene.to_string())?.animation {
        clip.0.apply(scene, time);
        if freeze {
            scene.as_object_mut().unwrap().remove("animation");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn clip() -> Value {
        serde_json::from_str(include_str!("../../../examples/animation.json")).unwrap()
    }
    #[test]
    fn reject_invalid_clips() {
        for (pointer, value) in [
            ("/animation/duration", json!(0)),
            ("/animation/tracks/1/target", json!("parts.vane.rotation")),
            (
                "/animation/tracks/0/target",
                json!("parts.missing.position"),
            ),
            ("/animation/tracks/0/keys/1/time", json!(0)),
            ("/animation/tracks/0/keys/0/value", json!(1)),
            ("/animation/tracks/0/interpolation", json!("bspline")),
            ("/animation/tracks/1/keys/0", json!([0, [0, 0, 4]])),
            ("/animation/tracks/2/keys/0/value", json!(-1)),
            ("/animation/tracks/3/keys/0/value", json!(1000001)),
        ] {
            let mut scene = clip();
            scene["animation"]["tracks"][0]["interpolation"] = json!("linear");
            *scene.pointer_mut(pointer).unwrap() = value;
            assert!(parse(&scene.to_string()).is_err(), "{pointer}");
        }
    }
    #[test]
    fn step_at_composed_clock_boundary() {
        let mut v = clip();
        v["animation"]["duration"] = json!(6);
        v["animation"]["timing"] = json!({"sourceDuration":4,"delays":[{"start":0,"end":4,"extra":1},{"start":2,"end":3,"extra":1}]});
        v["animation"]["tracks"][1]["interpolation"] = json!("step");
        for (time, z) in [(2.999999, 4.), (3.0, 7.), (9.0, 7.), (12., 4.)] {
            let mut snapshot = v.clone();
            sample(&mut snapshot, &json!({"time":time})).unwrap();
            assert_eq!(snapshot["parts"]["vane"]["position"][2], z)
        }
    }
}
