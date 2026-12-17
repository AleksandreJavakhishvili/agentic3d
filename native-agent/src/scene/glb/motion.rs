//! GLB rigid motion. Keep scale on the geometry leaf, so parent dimensions
//! never scale an attachment's translation or shear a rotating child.
use super::{json, BTreeMap, Buffer, Motion, Value};
use crate::scene::{
    animation::{delta, Channel, Clip, Mode, Track},
    Scene,
};

use crate::scene::quaternion;

impl Buffer {
    pub(super) fn motion_stream(&mut self, values: &[f32], width: usize) -> usize {
        let id = self.views.len();
        let start = self.data.len();
        for v in values {
            self.data.extend(v.to_le_bytes())
        }
        self.views
            .push(json!({"buffer":0,"byteOffset":start,"byteLength":self.data.len()-start}));
        let kind = match width {
            1 => "SCALAR",
            3 => "VEC3",
            4 => "VEC4",
            _ => unreachable!(),
        };
        self.accessors.push(
            json!({"bufferView":id,"count":values.len()/width,"componentType":5126,"type":kind}),
        );
        if width == 1 {
            self.accessors[id]["min"] = json!([values[0]]);
            self.accessors[id]["max"] = json!([values[values.len() - 1]]);
        }
        id
    }
}

// Carry authored instants through the clock exactly. Sampling only at regular
// intervals can miss an entire turn, a short reversal or a step boundary.
fn samples(
    clip: &Clip,
    track: &Track,
    rotation: bool,
    fps: u32,
    budget: &mut usize,
) -> Result<(Vec<f32>, Vec<f32>), String> {
    let mut times = Vec::new();
    let mut output = Vec::new();
    let mut previous = [0.; 4];
    let mut push = |t: f64, source: f64| -> Result<(), String> {
        *budget = budget
            .checked_sub(1)
            .ok_or("Animation exceeds one million GLB samples")?;
        let stamp = t as f32;
        if times.last().is_some_and(|&v| v >= stamp) {
            return Err(format!("GLB time precision exhausted at {}", track.target));
        }
        times.push(stamp);
        let Channel::Xyz(v) = track.at(source) else {
            return Err("Expected transform vector".into());
        };
        if rotation {
            output.extend(continuous(quaternion(v), &mut previous));
        } else {
            output.extend(v.map(|x| x as f32))
        }
        Ok(())
    };
    let first = track.keys[0].time;
    if first > 0. {
        push(0., 0.)?
    }
    push(clip.playback(first), first)?;
    for pair in track.keys.windows(2) {
        let (a, b) = (&pair[0], &pair[1]);
        let start = clip.playback(a.time);
        let end = clip.playback(b.time);
        let mut n = 1;
        if track.interpolation != Mode::Step {
            if rotation || track.interpolation != Mode::Linear || end - start != b.time - a.time {
                n = (((end - start) * f64::from(fps)).ceil() as usize).max(1);
            }
            // Short eased spans need intermediate samples even below one frame.
            if track.interpolation != Mode::Linear || end - start != b.time - a.time {
                n = n.max(8)
            }
            if rotation {
                let travel = a
                    .xyz()
                    .into_iter()
                    .zip(b.xyz())
                    .map(|(x, y)| delta(x, y).abs())
                    .sum::<f64>();
                n = n.max((travel / 10.).ceil() as usize);
            }
            // Distribute the playback sample budget across authored time to
            // retain quick motion outside a localized delay.
            for j in 1..n {
                let t = a.time + (b.time - a.time) * (j as f64 / n as f64);
                push(clip.playback(t), t)?;
            }
        }
        push(end, b.time)?;
    }
    if clip.playback(track.keys.last().unwrap().time) < clip.duration {
        push(clip.duration, clip.source(clip.duration))?;
    }
    Ok((times, output))
}

fn continuous(mut q: [f64; 4], previous: &mut [f64; 4]) -> [f32; 4] {
    if q.iter().zip(*previous).map(|(x, y)| x * y).sum::<f64>() < 0. {
        q = q.map(|x| -x)
    }
    *previous = q;
    q.map(|x| x as f32)
}

pub(super) fn encode(
    scene: &Scene,
    playback: Motion,
    nodes: &mut Vec<Value>,
    buffer: &mut Buffer,
    doc: &mut Value,
) -> Result<(), String> {
    let mut joints = BTreeMap::new();
    let mut roots = Vec::new();
    let mut children = vec![Vec::new(); nodes.len() + scene.parts.len()];
    let count = nodes.len();
    for i in 1..count {
        let name = nodes[i]["name"].as_str().unwrap().to_string();
        let Some(part) = scene.parts.get(&name) else {
            roots.push(i);
            continue;
        };
        let index = nodes.len();
        joints.insert(name, index);
        children[index].push(i);
        nodes[i].as_object_mut().unwrap().remove("matrix");
        nodes[i]["scale"] = json!(part.dimensions);
        nodes.push(json!({"translation":part.position,"rotation":quaternion(part.rotation)}));
    }
    for (name, part) in &scene.parts {
        let id = joints[name];
        if let Some(parent) = &part.parent {
            children[joints[parent]].push(id)
        } else {
            roots.push(id)
        }
    }
    for id in joints.values() {
        nodes[*id]["children"] = json!(children[*id]);
    }
    nodes[0]["children"] = json!(roots);
    let mut samplers = Vec::new();
    let mut channels = Vec::new();
    let mut add = |name: &str, rotation: bool, input: usize, output: usize, mode: &str| {
        channels.push(json!({"sampler":samplers.len(),"target":{"node":joints[name],"path":if rotation{"rotation"}else{"translation"}}}));
        samplers.push(json!({"input":input,"output":output,"interpolation":mode}));
    };
    match playback {
        Motion::Authored(fps) => {
            let clip = &scene
                .animation
                .as_ref()
                .ok_or("Expected an animated scene")?
                .0;
            if !clip.tracks.iter().any(|t| t.target.starts_with("parts.")) {
                return Err("Motion requires at least one part track".into());
            }
            let mut budget = 1_000_000;
            for t in &clip.tracks {
                let Some(path) = t.target.strip_prefix("parts.") else {
                    continue;
                };
                let (name, field) = path.split_once('.').unwrap();
                let rotation = field == "rotation";
                let (times, values) = samples(clip, t, rotation, fps, &mut budget)?;
                let input = buffer.motion_stream(&times, 1);
                let output = buffer.motion_stream(&values, if rotation { 4 } else { 3 });
                let mode = if t.interpolation == Mode::Step {
                    "STEP"
                } else {
                    "LINEAR"
                };
                add(name, rotation, input, output, mode);
            }
        }
        Motion::Physics(steps, control) => {
            let mut run = crate::scene::physics::Run::new(scene, steps, control)?;
            let count = steps * run.substeps() + 1;
            // One shared clock for every moving part. Preserve substep impacts
            // without converting the solver's quaternions through Euler angles.
            let moving: Vec<_> = run
                .world
                .bodies()
                .enumerate()
                .filter_map(|(i, _)| run.moving(i).then_some(i))
                .collect();
            let mut tracks: Vec<_> = moving
                .iter()
                .map(|&i| (run.names[i], Vec::new(), Vec::new(), [0.; 4]))
                .collect();
            if count * tracks.len() as u64 * 2 > 1_000_000 {
                return Err("Animation exceeds one million GLB samples".into());
            }
            let mut times = Vec::new();
            let body_count = run.names.len();
            let mut record =
                |world: &agentic3d_rigid::world::World, time: f64| -> Result<(), &'static str> {
                    crate::scene::physics::budget(world, body_count)?;
                    if (times.len() + 1) * tracks.len() * 2 > 1_000_000 {
                        return Err("Animation exceeds one million GLB samples");
                    }
                    let stamp = time as f32;
                    if times.last().is_some_and(|&t| t >= stamp) {
                        return Err("GLB time precision exhausted at adaptive collision");
                    }
                    times.push(stamp);
                    for ((_, positions, rotations, previous), body) in tracks
                        .iter_mut()
                        .zip(moving.iter().map(|&i| world.body(i).unwrap()))
                    {
                        let v = body.position.map(|x| x as f32);
                        if !v.iter().all(|x| x.is_finite()) {
                            return Err("Physics exceeds GLB coordinate precision");
                        }
                        positions.extend(v);
                        rotations.extend(continuous(body.orientation, previous));
                    }
                    Ok(())
                };
            record(&run.world, 0.)?;
            let substeps = run.substeps();
            for i in 0..count - 1 {
                if i % substeps == 0 {
                    run.prepare_tick(1 + i / substeps)?
                }
                run.intervals(i, |run, left, right| {
                    run.world
                        .step_observed(run.h * (right - left), |world, fraction| {
                            record(world, (i as f64 + left + (right - left) * fraction) * run.h)
                        })
                })?;
            }
            let input = buffer.motion_stream(&times, 1);
            for (name, positions, rotations, _) in tracks {
                add(
                    name,
                    false,
                    input,
                    buffer.motion_stream(&positions, 3),
                    "LINEAR",
                );
                add(
                    name,
                    true,
                    input,
                    buffer.motion_stream(&rotations, 4),
                    "LINEAR",
                );
            }
        }
    }
    doc["animations"] = json!([{"name":scene.name,"samplers":samplers,"channels":channels}]);
    Ok(())
}
