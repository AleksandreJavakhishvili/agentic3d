//! Bind authored rigid tracks once. Motion segments split at key reversals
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
        if config.bodies.values().any(|b| b.kind == "dynamic")
            && config.bodies.values().any(|b| b.contact_surface.is_some())
        {
            return Err("Animated dynamic worlds require primitive solids".into());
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
    fn counts(&self, a: f64, b: f64) -> Result<Vec<usize>, &'static str> {
        let mut counts = Vec::with_capacity(self.bindings.len());
        let mut budget = 4096usize;
        let time = |t| self.clip.time(t);
        for binding in self.bindings.values() {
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
            counts.push(count);
        }
        Ok(counts)
    }
    pub fn paths(&self, a: f64, b: f64) -> Result<Vec<PlatformPath>, &'static str> {
        let mut paths = Vec::with_capacity(self.bindings.len());
        let time = |t| self.clip.time(t);
        for ((&id, binding), count) in self.bindings.iter().zip(self.counts(a, b)?) {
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

impl super::Run<'_> {
    pub(crate) fn intervals(
        &mut self,
        index: u64,
        mut step: impl FnMut(&mut Self, f64, f64) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        if self.timeline.is_none() || !self.world.has_dynamics() {
            self.walk_interval(index)?;
            return step(self, 0., 1.);
        }
        let start = index as f64 * self.h;
        let end = (index + 1) as f64 * self.h;
        let mut a = start;
        let mut left = 0.;
        let local = (index % self.substeps()) as u8;
        for b in self.timeline.as_ref().unwrap().segments(start, end)? {
            let counts = self.timeline.as_ref().unwrap().counts(a, b)?;
            // The samples use powers of two. Keep turns below a half
            // revolution and evaluate every driver on the same clock.
            let count = (counts.into_iter().max().unwrap_or(1) / 64).max(1);
            let mut previous = a;
            for j in 1..=count {
                let t = if j == count {
                    b
                } else {
                    a + (b - a) * (j as f64 / count as f64)
                };
                let right = (t - start) / (end - start);
                if !self.walkers.is_empty() {
                    let paths = self.timeline.as_ref().unwrap().paths(previous, t)?;
                    self.segment(local, left == 0., self.h * (right - left), &paths)?;
                }
                let timeline = self.timeline.as_ref().unwrap();
                let time = timeline.clip.time(t);
                let targets = timeline
                    .bindings
                    .iter()
                    .map(|(&id, b)| (id, b.pose(time)))
                    .collect::<Vec<_>>();
                for &(id, pose) in &targets {
                    self.world
                        .drive_platform(id, pose, self.h * (right - left))?;
                }
                step(self, left, right)?;
                for (id, pose) in targets {
                    self.world.move_platform(id, pose)?;
                }
                previous = t;
                left = right;
            }
            a = b;
        }
        Ok(())
    }
}
