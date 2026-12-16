//! Pack evaluated world-space triangles for the shared CPU ray tracer.
use super::{
    asset::{cross, unit},
    color, evaluate, parse, Geometry, Scene, Vector,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

unsafe extern "C" {
    fn trace_cpu(
        data: *const u32,
        words: usize,
        out: *mut f32,
        count: usize,
        error: *mut u8,
        capacity: usize,
    ) -> u32;
}
pub(super) fn basis(position: Vector, target: Vector, roll: f64) -> Result<[Vector; 3], String> {
    let forward =
        unit(std::array::from_fn(|i| target[i] - position[i])).ok_or("Invalid view direction")?;
    let axis = if forward[2].abs() > 0.999999 {
        [0., 1., 0.]
    } else {
        [0., 0., 1.]
    };
    let right = unit(cross([0.; 3], forward, axis)).ok_or("Invalid camera basis")?;
    let up = cross([0.; 3], right, forward);
    let (s, c) = roll.to_radians().sin_cos();
    let right = std::array::from_fn(|i| right[i] * c + up[i] * s);
    Ok([right, cross([0.; 3], right, forward), forward])
}

pub(super) fn fill_normals(g: &mut Geometry) {
    if !g.normals.is_empty() {
        return;
    }
    g.normals.resize(g.positions.len(), [0.; 3]);
    for t in g.indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| g.positions[i as usize].map(f64::from));
        let n = cross(a, b, c);
        for &i in t {
            let current = &mut g.normals[i as usize];
            *current = std::array::from_fn(|k| (current[k] as f64 + n[k]) as f32);
        }
    }
    for n in &mut g.normals {
        *n = unit(n.map(f64::from)).unwrap_or_default().map(|x| x as f32);
    }
}
impl Geometry {
    pub(super) fn vertex_world(
        &self,
        i: usize,
        pose: super::Pose,
        dimensions: Vector,
    ) -> (Vector, Vector) {
        let delta = pose.rotate(std::array::from_fn(|k| {
            self.positions[i][k] as f64 * dimensions[k]
        }));
        let position = std::array::from_fn(|k| pose.origin[k] + delta[k]);
        let normal = unit(pose.rotate(std::array::from_fn(|k| {
            self.normals[i][k] as f64 / dimensions[k]
        })))
        .unwrap_or_default();
        (position, normal)
    }
}
fn word(x: f64) -> u32 {
    (x as f32).to_bits()
}
fn vec4(v: Vector, w: f64) -> [u32; 4] {
    [word(v[0]), word(v[1]), word(v[2]), word(w)]
}

fn encode(scene: &Scene, source: &Value, options: &Settings) -> Result<Vec<u32>, String> {
    let mut frame = evaluate(scene, Some(source))?;
    let vertices: usize = frame
        .instances
        .iter()
        .map(|p| frame.meshes[&p.mesh].indices.len())
        .sum();
    if vertices > 12_000_000 {
        return Err("Render exceeds four million triangles".into());
    }
    let camera = &scene.camera.0;
    let lens = camera.aperture > 0.;
    let textured = scene.materials.values().any(|m| m.grain.is_some());
    let flags = options.samples
        | (options.seed << 12)
        | ((lens as u32) << 28)
        | ((textured as u32) << 29)
        | ((options.progressive as u32) << 30)
        | ((options.adaptive as u32) << 31);
    let mut data = vec![
        (vertices / 3) as u32,
        scene.materials.len() as u32,
        scene.lights.len() as u32,
        options.width,
        options.height,
        flags,
    ];
    let [right, up, forward] = basis(camera.eye, camera.target, 0.)?;
    let env = scene.environment.as_ref().map(|e| &e.0);
    data.extend(vec4(camera.eye, 0.));
    data.extend(vec4(right, camera.span));
    data.extend(vec4(up, env.and_then(|e| e.strength).unwrap_or(1.)));
    data.extend(vec4(forward, env.map_or(0., |e| e.yaw.to_radians())));
    if lens {
        let focus = camera.focus_distance.unwrap_or_else(|| {
            (0..3)
                .map(|k| (camera.target[k] - camera.eye[k]).powi(2))
                .sum::<f64>()
                .sqrt()
        });
        data.extend([word(camera.aperture / 2.), word(focus), 0, 0]);
    }
    let mut cursor = data.len();
    data.resize(cursor + vertices * 8, 0);
    let mut bottom = f64::INFINITY;

    let materials: BTreeMap<_, _> = scene
        .materials
        .keys()
        .enumerate()
        .map(|(i, k)| (k.as_str(), i))
        .collect();
    for part in &frame.instances {
        let pose = part.pose;
        let mesh = frame.meshes.get_mut(&part.mesh).unwrap();
        fill_normals(mesh);
        let material = materials[part.material] as f64;
        for &i in &mesh.indices {
            let (position, normal) = mesh.vertex_world(i as usize, pose, part.dimensions);
            bottom = bottom.min(position[2]);
            data[cursor..cursor + 4].copy_from_slice(&vec4(position, material));
            let dst = cursor + vertices * 4;
            data[dst..dst + 4].copy_from_slice(&vec4(normal, 0.));
            cursor += 4;
        }
    }
    data[9] = word(bottom);
    for m in scene.materials.values() {
        let [r, g, b, _] = color(&m.color)?;
        data.extend(vec4(
            [r, g, b],
            match m.kind.as_str() {
                "metal" => 1.,
                "glass" => 2.,
                _ => 0.,
            },
        ));
        data.extend(vec4([m.roughness, m.ior.unwrap_or(1.5), m.dispersion], 0.));
        if textured {
            data.extend(m.grain.as_ref().map_or([0; 4], |grain| {
                let g = &grain.0;
                vec4([g.scale, g.pigment, g.roughness], g.bump)
            }));
        }
    }
    // Keep panel order stable because sampling consumes a sequence of random numbers.
    for key in source["lights"].as_object().unwrap().keys() {
        let l = &scene.lights[key];
        let [right, up, _] = basis(l.position, l.target, l.roll)?;
        let h = l.height.unwrap_or(l.size);
        let scale = l.power / (std::f64::consts::PI * h * l.size);
        let [r, g, b, _] = color(&l.color)?;
        data.extend(vec4(l.position, l.size / 2.));
        data.extend(vec4(right, h / 2.));
        data.extend(vec4(up, 0.));
        data.extend(vec4([r * scale, g * scale, b * scale], 0.));
    }
    Ok(data)
}

pub fn schema(revision: &Value, changes: &Value) -> Value {
    let dimension =
        |default| json!({"type":"integer","minimum":64,"maximum":4096,"default":default});
    json!({
    "revision":revision,"changes":changes,"time":{"type":"number","minimum":0},"freeze":{"type":"boolean"},
    "label":{"type":"string","minLength":1,"maxLength":64,"default":"Studio render"},
    "width":dimension(800),"height":dimension(600),
    "samples":{"type":"integer","minimum":1,"maximum":512,"default":16},
    "sampleSeed":{"type":"integer","minimum":0,"maximum":65535,"default":0},
    "backend":{"enum":["cpu","auto"],"default":"cpu"},
    "toneMapping":{"enum":["standard","filmic"],"default":"standard"},
    "sampler":{"enum":["random","progressive"],"default":"random"},
    "adaptive":{"type":"boolean","default":false},
    "denoise":{"type":"boolean","default":false}
    })
}

struct Settings {
    width: u32,
    height: u32,
    samples: u32,
    seed: u32,
    progressive: bool,
    adaptive: bool,
}

fn settings(args: &Value) -> Result<(Settings, Value), String> {
    let fields = schema(&Value::Null, &Value::Null);
    let mut v = json!({});
    for (key, field) in fields.as_object().unwrap() {
        let Some(default) = field.get("default") else {
            continue;
        };
        let x = args.get(key).unwrap_or(default);
        let ok = match field["type"].as_str() {
            Some("integer") => x.as_u64().is_some_and(|n| {
                n >= field["minimum"].as_u64().unwrap() && n <= field["maximum"].as_u64().unwrap()
            }),
            Some("boolean") => x.is_boolean(),
            Some("string") => x
                .as_str()
                .is_some_and(|s| (1..=64).contains(&s.trim().encode_utf16().count())),
            _ => field["enum"].as_array().unwrap().contains(x),
        };
        if !ok {
            return Err(format!("Invalid render option {key}"));
        }
        v[key] = x.clone();
    }
    v["label"] = json!(v["label"].as_str().unwrap().trim());
    v["backend"] = json!("cpu");
    let number = |key: &str| v[key].as_u64().unwrap() as u32;
    Ok((
        Settings {
            width: number("width"),
            height: number("height"),
            samples: number("samples"),
            seed: number("sampleSeed"),
            progressive: v["sampler"] == "progressive",
            adaptive: v["adaptive"] == true,
        },
        v,
    ))
}

pub fn run(
    revision: i64,
    source: Value,
    args: &Value,
    replay: Option<Value>,
) -> Result<Value, String> {
    let start = Instant::now();
    let (options, mut receipt) = settings(args)?;
    if let Some(info) = replay {
        receipt["replay"] = info;
    }
    let scene = parse(&source.to_string())?;
    let packet = encode(&scene, &source, &options)?;
    let mut pixels = vec![[0f32; 4]; (options.width * options.height) as usize];
    let mut error = [0u8; 256];
    // SAFETY: the bridge checks the frame word count and output pixel count,
    // writes four floats per pixel, and joins every worker before returning.
    let threads = unsafe {
        trace_cpu(
            packet.as_ptr(),
            packet.len(),
            pixels.as_mut_ptr().cast(),
            pixels.len(),
            error.as_mut_ptr(),
            error.len(),
        )
    };
    if threads == 0 {
        return Err(String::from_utf8_lossy(&error)
            .trim_end_matches('\0')
            .to_owned());
    }
    drop(packet);
    let (bytes, report) = crate::display::develop(
        pixels,
        options.width,
        options.height,
        options.samples,
        scene.exposure,
        &receipt,
    )?;
    receipt
        .as_object_mut()
        .unwrap()
        .extend(report.as_object().unwrap().clone());
    receipt["threads"] = json!(threads);
    receipt["elapsedMs"] = json!(start.elapsed().as_secs_f64() * 1000.);
    receipt["revision"] = json!(revision);
    let dir = crate::output_dir("renders", &format!("r{revision}")).map_err(|e| e.to_string())?;
    let png = dir.join("render.png");
    let mut shot = receipt.clone();
    shot["id"] = json!(dir.file_name().unwrap().to_string_lossy());
    shot["time"] = json!(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis());
    shot["scene"] = source;
    let pending = dir.join("pending.json");
    if let Err(e) = fs::write(&png, bytes)
        .and_then(|_| fs::write(&pending, shot.to_string()))
        .and_then(|_| fs::rename(&pending, dir.join("shot.json")))
    {
        let _ = fs::remove_dir_all(&dir);
        return Err(e.to_string());
    }
    receipt["renderId"] = shot["id"].take();
    receipt["png"] = json!(png);
    Ok(receipt)
}

pub fn list(revision: i64, include_scene: bool) -> Result<Value, Box<dyn std::error::Error>> {
    let prefix = format!("r{revision}-");
    let entries = match fs::read_dir(crate::home()?.join("renders")) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(json!([])),
        Err(e) => return Err(e.into()),
    };
    let mut shots = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(id) = name.to_str() else { continue };
        if !id.starts_with(&prefix) || !entry.file_type()?.is_dir() {
            continue;
        }
        let data = match fs::read(entry.path().join("shot.json")) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        };
        let mut shot: Value = serde_json::from_slice(&data)?;
        if shot["id"] != id || shot["revision"] != revision {
            return Err("Invalid render metadata".into());
        }
        if !include_scene {
            shot.as_object_mut().unwrap().remove("scene");
        }
        shot["png"] = json!(entry.path().join("render.png"));
        shots.push(shot);
    }
    shots.sort_by_key(|shot| shot["time"].as_u64());
    Ok(Value::Array(shots))
}
