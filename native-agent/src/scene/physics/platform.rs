//! Bind authored rigid tracks once. Walking segments split at key reversals
//! and loop boundaries, without repeating a jump press inside a substep.
use super::{quaternion, Config, Scene, Vector, World};
use crate::scene::animation::{Channel, Clip, Track};
use agentic3d_rigid::world::{PlatformPath, PlatformPose};
use std::collections::BTreeMap;

struct Binding<'a> {
    position: Vector,
    rotation: Vector,
    translation: Option<&'a Track>,
    turn: Option<&'a Track>,
}
impl Binding<'_> {
    fn pose(&self, t: f64) -> PlatformPose {
        let sample = |track: Option<&Track>, base| match track.map(|tr| tr.at(t)) {
            Some(Channel::Xyz(v)) => v,
            _ => base,
        };
        PlatformPose {
            position: sample(self.translation, self.position),
            orientation: quaternion(sample(self.turn, self.rotation)),
        }
    }
}
pub(in crate::scene) struct Timeline<'a> {
    clip: &'a Clip,
    bindings: BTreeMap<usize, Binding<'a>>,
    keys: Vec<f64>,
}
impl<'a> Timeline<'a> {
    pub fn bind(
        scene: &'a Scene,
        config: &Config,
        names: &[&str],
        world: &mut World,
    ) -> Result<Option<Self>, String> {
        let platforms = names
            .iter()
            .enumerate()
            .filter_map(|(i, &n)| {
                let spec = &config.bodies[n];
                (spec.kind == "kinematic" && spec.walk.is_none()).then_some(i)
            })
            .collect::<Vec<_>>();
        let Some(clip) = scene.animation.as_ref().map(|c| &c.0) else {
            if !platforms.is_empty() {
                return Err("Kinematic platforms require animation tracks".into());
            }
            return Ok(None);
        };
        if config.bodies.values().any(|b| b.kind == "dynamic") {
            return Err("Animated platforms require a walking world".into());
        }
        let mut bindings = BTreeMap::new();
        let mut keys = vec![0.];
        for track in &clip.tracks {
            let mut fields = track.target.split('.');
            let (Some("parts"), Some(name), Some(field)) =
                (fields.next(), fields.next(), fields.next())
            else {
                return Err("Expected a platform transform track".into());
            };
            let id = names
                .iter()
                .position(|&n| n == name)
                .ok_or("Track must target a physics platform")?;
            let spec = &config.bodies[name];
            if spec.kind != "kinematic" || spec.walk.is_some() || spec.sensor {
                return Err(format!("Expected a solid kinematic platform: {name}"));
            }
            let part = &scene.parts[name];
            let binding = bindings.entry(id).or_insert(Binding {
                position: part.position,
                rotation: part.rotation,
                translation: None,
                turn: None,
            });
            match field {
                "position" => binding.translation = Some(track),
                "rotation" => binding.turn = Some(track),
                _ => return Err("Unsupported platform track".into()),
            }
            keys.extend(track.keys.iter().map(|k| clip.playback(k.time)));
        }
        if platforms.iter().any(|i| !bindings.contains_key(i)) {
            return Err("Missing platform track".into());
        }
        keys.sort_by(f64::total_cmp);
        keys.dedup();
        for (&id, b) in &bindings {
            world.move_platform(id, b.pose(0.))?
        }
        Ok(Some(Self {
            clip,
            bindings,
            keys,
        }))
    }
    pub fn segments(&self, start: f64, end: f64) -> Result<Vec<f64>, &'static str> {
        let duration = self.clip.duration;
        let cycle = |t: f64| {
            if self.clip.repeat {
                (t / duration).floor()
            } else {
                0.
            }
        };
        let (first, last) = (cycle(start), cycle(end));
        if last > 9e15 || last - first > 1024. {
            return Err("Platform loop budget exceeded");
        }
        let mut cuts = vec![];
        let epsilon = 8. * f64::EPSILON * end;
        for i in first as u64..=last as u64 {
            let base = i as f64 * duration;
            let begin = self.keys.partition_point(|k| base + k <= start + epsilon);
            for &k in &self.keys[begin..] {
                let at = k + base;
                if at >= end - epsilon {
                    break;
                }
                if at > cuts.last().copied().unwrap_or(start) + epsilon {
                    cuts.push(at)
                }
                if cuts.len() >= 1024 {
                    return Err("Platform segment budget exceeded");
                }
            }
        }
        cuts.push(end);
        Ok(cuts)
    }
    pub fn paths(&self, a: f64, b: f64) -> Result<Vec<PlatformPath>, &'static str> {
        let mut paths = Vec::with_capacity(self.bindings.len());
        let mut budget = 4096usize;
        let time = |t| self.clip.time(t);
        for (&id, binding) in &self.bindings {
            // Sample inside the interval to distinguish full revolutions
            // from stationary endpoints and discontinuous step keys.
            let mut count = 1;
            if let Some(track) = binding.turn {
                let angle = |t| match track.at(time(t)) {
                    Channel::Xyz(v) => v,
                    _ => unreachable!(),
                };
                let (left, right) = (
                    angle(a),
                    angle(b - ((b - a) * 1e-10).max(4. * f64::EPSILON * b)),
                );
                let travel: f64 = left
                    .into_iter()
                    .zip(right)
                    .map(|(x, y)| (x - y).abs())
                    .sum();
                // Bisect on the same time grid as the SDK. The endpoint of
                // a partial turn can also be the maximum walkable slope.
                count = (travel.ceil().max(1.) as usize)
                    .checked_next_power_of_two()
                    .ok_or("Platform rotation budget exceeded")?;
            }
            budget = budget
                .checked_sub(count)
                .ok_or("Platform rotation budget exceeded")?;
            let poses = (1..=count)
                .map(|i| {
                    binding.pose(time(if i == count {
                        b
                    } else {
                        a + (b - a) * (i as f64 / count as f64)
                    }))
                })
                .collect();
            paths.push(PlatformPath { id, poses });
        }
        Ok(paths)
    }
}
