//! Pack evaluated world-space triangles for the shared CPU ray tracer.
mod compare;
pub use compare::compare;
mod lighting;
#[cfg(all(feature = "metal", target_os = "macos"))]
mod metal;
mod meter;
mod preview;
pub(crate) use preview::Preview;
mod sheet;
mod variants;
mod verify;
use super::{
    color, evaluate, parse,
    projection::{basis, fill_normals},
    Scene, Vector,
};
use crate::display::Guide;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
pub(crate) use variants::check_tracks;

unsafe extern "C" {
    fn trace_cpu(
        data: *const u32,
        words: usize,
        out: *mut f32,
        count: usize,
        variants: usize,
        guides: *mut f32,
        stride: usize,
        diffuse_variance: bool,
        edges: bool,
        error: *mut u8,
        capacity: usize,
    ) -> u32;
}
fn word(x: f64) -> u32 {
    (x as f32).to_bits()
}
fn vec4(v: Vector, w: f64) -> [u32; 4] {
    [word(v[0]), word(v[1]), word(v[2]), word(w)]
}

fn encode(
    scene: &Scene,
    source: &Value,
    mut frame: super::Frame<'_>,
    vertices: usize,
    options: &Settings,
    variants: &[Value],
) -> Result<(Vec<u32>, usize), String> {
    let camera = &scene.camera.0;
    let lens = camera.aperture > 0.;
    let textured = !variants.is_empty() || scene.materials.values().any(|m| m.grain.is_some());
    let flags = options.samples
        | options.sampler_flags
        | (options.seed << 12)
        | ((lens as u32) << 28)
        | ((textured as u32) << 29)
        | ((options.adaptive as u32) << 31);
    let panels = variants
        .iter()
        .filter_map(|v| v["lights"].as_object().map(|m| m.len()))
        .max()
        .unwrap_or(scene.lights.len());
    let mut data = vec![
        (vertices / 3) as u32,
        scene.materials.len() as u32,
        panels as u32,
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
    let shading = data.len();
    if variants.is_empty() {
        encode_surfaces(&mut data, &scene.materials, &scene.lights, source, textured)?;
    } else {
        for (index, pass) in variants.iter().enumerate() {
            let materials = serde_json::from_value(pass["materials"].clone())
                .map_err(|e| format!("variants[{index}]: {e}"))?;
            let lights: super::Names<super::Light> = serde_json::from_value(pass["lights"].clone())
                .map_err(|e| format!("variants[{index}]: {e}"))?;
            super::validate_surfaces(&materials, &lights)
                .map_err(|e| format!("variants[{index}]: {e}"))?;
            encode_surfaces(&mut data, &materials, &lights, pass, textured)?;
            // The CPU decoder skips zero-area panels without consuming any sample dimensions.
            data.resize(data.len() + (panels - lights.len()) * 16, 0);
        }
    }
    Ok((data, shading))
}

fn encode_surfaces(
    data: &mut Vec<u32>,
    materials: &super::Names<super::Material>,
    lights: &super::Names<super::Light>,
    source: &Value,
    textured: bool,
) -> Result<(), String> {
    for m in materials.values() {
        let [r, g, b, _] = color(&m.color)?;
        data.extend(vec4(
            [r, g, b],
            match m.kind.as_str() {
                "metal" => 1.,
                "glass" => 2.,
                _ => 0.,
            },
        ));
        data.extend(vec4(
            [m.roughness, m.ior.unwrap_or(1.5), m.dispersion],
            m.attenuation_distance.unwrap_or(0.),
        ));
        if textured {
            data.extend(m.grain.as_ref().map_or([0; 4], |grain| {
                let g = &grain.0;
                vec4([g.scale, g.pigment, g.roughness], g.bump)
            }));
        }
    }
    // Keep panel order stable because sampling consumes a sequence of random numbers.
    for key in source["lights"].as_object().unwrap().keys() {
        let l = &lights[key];
        let [right, up, _] = basis(l.position, l.target, l.roll)?;
        let h = l.height.unwrap_or(l.size);
        let scale = l.power / (std::f64::consts::PI * h * l.size);
        let [r, g, b, _] = color(&l.color)?;
        data.extend(vec4(l.position, l.size / 2.));
        data.extend(vec4(right, h / 2.));
        data.extend(vec4(up, 0.));
        data.extend(vec4([r * scale, g * scale, b * scale], 0.));
    }
    Ok(())
}

pub fn schema(revision: &Value, changes: &Value) -> Value {
    let backends = if cfg!(all(feature = "metal", target_os = "macos")) {
        json!(["cpu", "auto", "metal"])
    } else {
        json!(["cpu", "auto"])
    };
    let dimension =
        |default| json!({"type":"integer","minimum":64,"maximum":4096,"default":default});
    json!({
    "revision":revision,"settingsFrom":revision,"changes":changes,"time":{"type":"number","minimum":0},"freeze":{"type":"boolean"},
    "label":{"type":"string","minLength":1,"maxLength":64,"default":"Studio render"},
    "verify":{"type":"object","required":["width","height","samples"],"description":"Lighting recheck at preview exposures. Original plus alternatives (1–6, default 1)."},
    "winnerOnly":{"type":"boolean","description":"Return only the lighting winner."},
    "lighting":{"enum":["studio","camera-fill","fill-sweep"],"description":"Rank added panels with autoExposure. Returns winning renderId and ordered comparison."},
    "variants":{"type":"array","minItems":2,"maxItems":8,"items":{"type":"object","properties":{"materials":{"type":"object"},"lights":{"type":"object"}},"additionalProperties":false},"description":"Compare finishes or lights at fixed exposure. Control {}. Max 4194304 pixels total."},
    "preview":{"type":"boolean","description":"320x240, 16 samples, paired sampler, smooth denoise. Explicit fields win."},
    "width":dimension(800),"height":dimension(600),
    "samples":{"type":"integer","minimum":1,"maximum":512,"default":16},
    "sampleSeed":{"type":"integer","minimum":0,"maximum":65535,"default":0},
    "backend":{"enum":backends,"default":"cpu"},
    "toneMapping":{"enum":["standard","filmic"],"default":"standard"},
    "sampler":{"enum":["random","progressive","split","paired"],"default":"random"},
    "adaptive":{"enum":[false,true,"edges"],"default":false,"description":"edges spends half the sample budget on interiors and up to the full count on mixed or dispersive pixels."},
    "meters":{"type":"array","minItems":1,"maxItems":8,"items":{"type":"object"},"description":"Compare autoExposure options on one trace. Returns ordered PNG paths and edits. Omit exposure, autoExposure, inline and bundle."},
    "autoExposure":meter::schema(),"exposure":{"type":"number","minimum":-8,"maximum":8},
    "motion":{"type":"object","description":"Requires bundle. Animate GLB tracks. time selects PNG pose.","properties":{"fps":{"type":"integer","minimum":1,"maximum":240}},"additionalProperties":false},
    "ground":super::ground::schema(),"product":super::glb::product::schema(),"bundle":{"type":"boolean"},"inline":{"type":"boolean"},
    "denoise":{"enum":[false,true,"guided","robust","diffuse","smooth","studio"],"default":false}
    })
}

struct Settings {
    width: u32,
    height: u32,
    samples: u32,
    seed: u32,
    sampler_flags: u32,
    adaptive: bool,
}

fn settings(args: &Value) -> Result<(Settings, Value), String> {
    for key in ["bundle", "inline"] {
        if args.get(key).is_some_and(|v| !v.is_boolean()) {
            return Err(format!("Invalid render option {key}"));
        }
    }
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
    if v["backend"] == "auto" {
        v["backend"] = json!("cpu");
    }
    let number = |key: &str| v[key].as_u64().unwrap() as u32;
    Ok((
        Settings {
            width: number("width"),
            height: number("height"),
            samples: number("samples"),
            seed: number("sampleSeed"),
            // Shared packet layout in native/sampling.h.
            sampler_flags: match v["sampler"].as_str() {
                Some("progressive") => 1 << 30,
                Some("split") => (1 << 30) | (1 << 11),
                Some("paired") => 1 << 11,
                _ => 0,
            },
            adaptive: v["adaptive"] != false,
        },
        v,
    ))
}

const DELIVERY_HINT: &str =
    "deliver:{preview:true} renders and exports at 320x240. Override width,height,samples or backend (default cpu). Use deliver.settingsFrom:N to reuse revision N’s saved bundle settings with optional overrides. Add deliver.motion:{fps:30} for animated GLB, deliver.time for PNG pose. verifiedSha256 confirms file read-back before publication. Find model.glb, render.png and scene.json beside the returned manifest.";
const DELIVERY_KEYS: &[&str] = &[
    "settingsFrom",
    "preview",
    "width",
    "height",
    "samples",
    "sampleSeed",
    "backend",
    "toneMapping",
    "sampler",
    "adaptive",
    "denoise",
    "time",
    "motion",
    "replay",
    "product",
    "label",
];

pub fn delivery_hint() -> String {
    let mut hint = DELIVERY_HINT.to_owned();
    if crate::web_player_enabled() {
        hint.push_str(concat!(
            r#" Game save + win check + offline HTML, PNG, scene and replay in one call. Complete game deliver fields, e.g. {"winningInputs":[{"x":1,"y":0,"ticks":30},{"x":0,"y":1,"ticks":10}],"retime":"turn"}. "#,
            r#"winningInputs: original runs (x,y in [-1,1], optional boolean action, 1..600 ticks/run, 10000 total max), "base" for the base revision's verified win, or {"revision":N} to reuse N's controls on the current edit. "#,
            r#"Optional retime: "turn" shifts one direction change, "nearest" shifts one press. Both minimize absolute shift. See timing.shift and timing.selected. For a press window use {press,hold,from,through} (one-based)."#
        ));
    }
    hint
}

pub const PICK_HINT: &str = "Pick scene:{renderId} from base. deliver:{} copies its PNG. deliver:{scale:2} retraces at double size. Add scene.take:{renderId,only:[\"/lights\"]} to copy authored paths from another base preview and retrace.";

pub fn delivery_schema(inputs: &Value, retime: &Value, revision: &Value, pick: bool) -> Value {
    let mut keys = DELIVERY_KEYS.to_vec();
    keys.extend(["inline", "device"]);
    if pick {
        keys.push("scale");
    }
    let mut schema = json!({"type":"object","description":delivery_hint(),"properties":{"inline":{"const":false}}});
    if crate::web_player_enabled() {
        schema["oneOf"] = json!([{"propertyNames":{"enum":keys}},
            {"type":"object","properties":{"winningInputs":{"oneOf":[inputs,{"const":"base"},{"type":"object","properties":{"revision":revision},"required":["revision"],"additionalProperties":false}]},"retime":retime},
             "required":["winningInputs"],"additionalProperties":false}]);
    } else {
        schema["propertyNames"] = json!({"enum":keys});
    }
    schema
}

pub fn delivery_options(value: &Value) -> Result<Value, String> {
    for key in value.as_object().ok_or("Expected deliver options")?.keys() {
        if !DELIVERY_KEYS.contains(&key.as_str()) {
            return Err(format!("Unknown deliver option {key}"));
        }
    }
    let mut args = value.clone();
    args["bundle"] = json!(true);
    Ok(args)
}

fn trace(
    packet: &mut [u32],
    shading: usize,
    options: &Settings,
    receipt: &Value,
    meters: &[Option<crate::display::meter::Meter>],
    exposures: &[f64],
) -> Result<(Vec<crate::display::Image>, Option<u32>, usize), String> {
    let passes = exposures.len();
    let area = (options.width * options.height) as usize;
    let mut pixels = vec![[0f32; 4]; area * passes];
    let diffuse_variance = matches!(
        receipt["denoise"].as_str(),
        Some("robust" | "diffuse" | "smooth" | "studio")
    );
    let edges = receipt["adaptive"] == "edges";
    let guided = diffuse_variance || receipt["denoise"] == "guided";
    let mut guides = (guided || edges).then(|| vec![Guide::default(); pixels.len()]);
    let (threads, builds) = if receipt["backend"] == "metal" {
        #[cfg(all(feature = "metal", target_os = "macos"))]
        {
            let builds = metal::render(
                packet,
                shading,
                area,
                &mut pixels,
                guides.as_deref_mut(),
                edges,
            )?;
            (None, builds)
        }
        #[cfg(not(all(feature = "metal", target_os = "macos")))]
        {
            let _ = shading;
            return Err("Metal unavailable".into());
        }
    } else {
        let mut error = [0u8; 256];
        // SAFETY: the bridge checks the frame word count and output pixel count,
        // writes four floats per pixel plus the checked optional guide stride, and joins every worker before returning.
        let threads = unsafe {
            trace_cpu(
                packet.as_ptr(),
                packet.len(),
                pixels.as_mut_ptr().cast(),
                pixels.len(),
                passes,
                guides
                    .as_mut()
                    .map_or(std::ptr::null_mut(), |g| g.as_mut_ptr().cast()),
                std::mem::size_of::<Guide>() / std::mem::size_of::<f32>(),
                diffuse_variance || options.samples <= 16,
                edges,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if threads == 0 {
            return Err(String::from_utf8_lossy(&error)
                .trim_end_matches('\0')
                .to_owned());
        }

        (Some(threads), 1)
    };
    if !guided {
        guides = None;
    }
    let develop = |raw, guide, ev, pass: usize| {
        // Read the actual pass after any lighting shortlist has repacked the
        // shading records. IDs in the guide follow encode_surfaces order.
        let rough_metals = if receipt["denoise"] == "studio"
            && crate::display::filter_samples(options.samples, receipt) >= 8
        {
            let stride = (packet.len() - shading) / passes;
            let start = shading + pass * stride;
            let words = if packet[5] & (1 << 29) != 0 { 12 } else { 8 };
            packet[start..start + stride]
                .chunks_exact(words)
                .take(packet[1] as usize)
                .map(|m| f32::from_bits(m[3]) == 1. && f32::from_bits(m[4]) >= 0.25)
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        crate::display::develop(
            raw,
            options.width,
            options.height,
            options.samples,
            ev,
            receipt,
            guide,
            meters,
            &rough_metals,
        )
    };
    let images = if passes == 1 {
        develop(pixels, guides.as_deref(), exposures[0], 0)?
    } else {
        let mut images = Vec::with_capacity(passes);
        for (i, chunk) in pixels.chunks_exact(area).enumerate() {
            images.extend(develop(
                chunk.to_vec(),
                guides.as_ref().map(|g| &g[i * area..(i + 1) * area]),
                exposures[i],
                i,
            )?);
        }
        images
    };
    Ok((images, threads, builds))
}

fn vertex_count(frame: &super::Frame<'_>) -> Result<usize, String> {
    let vertices: usize = frame
        .instances
        .iter()
        .map(|p| frame.meshes[&p.mesh].indices.len())
        .sum();
    if vertices > 12_000_000 {
        return Err("Render exceeds four million triangles".into());
    }
    Ok(vertices)
}

pub fn run(
    revision: i64,
    mut source: Value,
    args: &Value,
    replay: Option<Value>,
    project: Option<Vec<u8>>,
    ground: Option<Value>,
    staged: bool,
) -> Result<Value, String> {
    let start = Instant::now();
    if args.get("product").is_some() && project.is_none() {
        return Err("Product requires bundle:true".into());
    }
    if args.get("motion").is_some() && project.is_none() {
        return Err("Motion requires bundle:true".into());
    }
    let (mut options, mut receipt) = settings(args)?;
    if let Some(ev) = args.get("exposure") {
        source["exposure"] = ev.clone();
    }

    let frame_json = source.to_string();
    if project.is_some() && frame_json.len() > crate::MAX_SOURCE {
        return Err("Scene exceeds 32 MB".into());
    }
    let scene = parse(&frame_json)?;
    drop(frame_json);
    if args
        .get("winnerOnly")
        .is_some_and(|v| !v.is_boolean() || args.get("lighting").is_none())
    {
        return Err("winnerOnly requires a lighting search and a boolean".into());
    }
    let winner_only = args["winnerOnly"] == true;
    let mut search_args;
    let mut labels = Vec::new();
    let args = if let Some(strategy) = args.get("lighting") {
        if args.get("variants").is_some() || args["autoExposure"] == false {
            return Err(
                "Lighting search requires automatic exposure and generates its own variants".into(),
            );
        }
        let rigs = lighting::rigs(
            &scene,
            strategy.as_str().ok_or("Expected lighting strategy")?,
        )?;
        let (names, patches): (Vec<_>, Vec<_>) = rigs.into_iter().unzip();
        labels = names;
        search_args = args.clone();
        search_args["variants"] = Value::Array(patches);
        if args.get("autoExposure").is_none() {
            search_args["autoExposure"] = json!(true)
        }
        &search_args
    } else {
        args
    };
    let mut variants = variants::prepare(&source, args, &options)?;
    let frame = evaluate(&scene, Some(&source))?;
    let vertices = vertex_count(&frame)?;
    let meters = meter::prepare(
        &scene,
        &frame,
        options.width as usize,
        options.height as usize,
        args,
    )?;
    // Encode the GLB before tracing fills missing normals in the shared meshes.
    let mut delivery = if let Some(editable) = project {
        let mut request = receipt.clone();
        for key in ["replay", "time", "freeze"] {
            if let Some(v) = args.get(key) {
                request[key] = v.clone();
            }
        }
        let mut product_options = args.get("product").cloned();
        if let Some(floor) = args["ground"].get("floor") {
            let options = product_options.get_or_insert_with(|| json!({}));
            if let Some(o) = options.as_object_mut() {
                if !o.contains_key("include") && !o.contains_key("exclude") {
                    o.insert("exclude".into(), json!([floor]));
                }
            }
        }
        if let Some(options) = &product_options {
            if let Some(contacts) = args["ground"]["requireContacts"].as_array() {
                for id in contacts {
                    if options["include"]
                        .as_array()
                        .is_some_and(|ids| !ids.contains(id))
                        || options["exclude"]
                            .as_array()
                            .is_some_and(|ids| ids.contains(id))
                    {
                        return Err(format!("Required contact omitted from product: {id}"));
                    }
                }
            }
            request["product"] = options.clone();
            request["bundle"] = json!(true);
        }
        let super::glb::Export {
            bytes: glb,
            instances,
            meshes,
            product,
        } = if let Some(motion) = args.get("motion") {
            // The still has already been sampled. Export the original clip from
            // the same immutable bytes published as the editable project.
            request["motion"] = motion.clone();
            request["bundle"] = json!(true);
            super::glb::export(
                std::str::from_utf8(&editable).map_err(|e| e.to_string())?,
                Some(super::glb::Motion::authored(motion)?),
                product_options.as_ref(),
            )?
        } else {
            super::glb::export_frame(&scene, &frame, None, product_options.as_ref())?
        };
        let mut manifest = json!({"version":1,"revision":revision,"request":request,
            "instances":instances,"meshes":meshes});
        if let Some(info) = product {
            manifest["product"] = info;
        }
        if let Some(info) = &ground {
            manifest["ground"] = info.clone();
        }
        Some((editable, glb, manifest))
    } else {
        None
    };
    if let Some(info) = ground {
        receipt["ground"] = info;
    }
    if let Some(info) = replay {
        receipt["replay"] = info;
    }
    let verification =
        verify::Verification::prepare(args, &scene, &frame, &meters, variants.len())?;
    let (mut packet, shading) = encode(&scene, &source, frame, vertices, &options, &variants)?;
    let preview_count = variants.len().max(1);
    let (mut images, mut threads, mut builds) = trace(
        &mut packet,
        shading,
        &options,
        &receipt,
        &meters,
        &vec![scene.exposure; preview_count],
    )?;
    drop(meters);
    let mut indices: Vec<_> = (0..images.len()).collect();
    let mut preview_winner = None;
    let mut traces = preview_count;
    if let Some(plan) = verification {
        let (best, selected) = plan.shortlist(&images);
        preview_winner = Some(best);
        indices = selected;
        let final_quality = plan.settings;
        if (options.width, options.height, options.samples)
            == (
                final_quality.width,
                final_quality.height,
                final_quality.samples,
            )
        {
            let mut i = 0;
            images.retain(|_| {
                let keep = indices.contains(&i);
                i += 1;
                keep
            });
        } else {
            options = final_quality;
            receipt["width"] = json!(options.width);
            receipt["height"] = json!(options.height);
            receipt["samples"] = json!(options.samples);
            let exposures: Vec<_> = indices
                .iter()
                .map(|&i| images[i].1["metering"]["exposure"].as_f64().unwrap())
                .collect();
            drop(images);
            verify::repack(&mut packet, shading, preview_count, &indices, &options);
            let additional;
            (images, threads, additional) = trace(
                &mut packet,
                shading,
                &options,
                &receipt,
                &[Some(plan.meter)],
                &exposures,
            )?;
            builds += additional;
            traces += indices.len();
        }
    }
    drop(packet);
    let passes = if variants.is_empty() {
        1
    } else {
        indices.len()
    };
    let comparison = (!variants.is_empty() && !winner_only)
        .then(|| sheet::sheet(&images, options.width, options.height))
        .transpose()?;

    let study = args.get("meters").is_some();
    let mut shots = Vec::new();
    let mut published = Vec::new();
    for (index, (bytes, report)) in indices.into_iter().zip(images) {
        let mut receipt = receipt.clone();
        if let Some(pass) = variants.get_mut(index) {
            source["materials"] = pass["materials"].take();
            source["lights"] = pass["lights"].take();
            receipt["label"] = match labels.get(index) {
                Some(name) => json!(name),
                None => json!(format!("Variant {}", index + 1)),
            };
        } else if study {
            receipt["label"] = json!(format!("Exposure {}", index + 1));
        }
        receipt
            .as_object_mut()
            .unwrap()
            .extend(report.as_object().unwrap().clone());
        if let Some(info) = report.get("metering") {
            source["exposure"] = info["exposure"].clone();
        }
        if let Some((_, _, manifest)) = &mut delivery {
            if report.get("metering").is_some() || args.get("exposure").is_some() {
                // Pin the final EV after replay/animation while preserving the editable tracks.
                manifest["request"]["exposure"] = source["exposure"].clone();
            }
            if let Some(info) = report.get("metering") {
                manifest["metering"] = info.clone();
            }
        }
        if let Some(n) = threads {
            receipt["threads"] = json!(n);
        }
        receipt["elapsedMs"] = json!(start.elapsed().as_secs_f64() * 1000.);
        receipt["revision"] = json!(revision);

        if !staged && delivery.is_none() {
            preview::remember(&mut receipt, &source, args, index);
        }
        let snapshot = if study || passes > 1 {
            source.clone()
        } else {
            source.take()
        };
        let result = publish(
            revision,
            snapshot,
            receipt,
            bytes,
            delivery.take(),
            args,
            staged,
        );
        let (shot, dir) = match result {
            Ok(pair) => pair,
            Err(e) => {
                for path in published {
                    let _ = fs::remove_dir_all(path);
                }
                return Err(e);
            }
        };
        if !study && passes == 1 {
            return Ok(shot);
        }
        published.push(dir);
        if !labels.is_empty() {
            let mut entry = json!({"renderId":shot["renderId"],"png":shot["png"],"label":shot["label"],"score":shot["metering"]["score"],"exposure":shot["metering"]["exposure"]});
            if preview_winner.is_some() {
                entry["previewIndex"] = json!(index)
            }
            shots.push(entry);
            continue;
        }
        if comparison.is_some() {
            shots.push(
                json!({"renderId":shot["renderId"],"png":shot["png"],"metrics":shot["metrics"]}),
            );
            continue;
        }
        shots.push(json!({"renderId":shot["renderId"],"png":shot["png"],
        "changes":{"exposure":source["exposure"]},"metering":shot["metering"]}));
    }
    if passes > 1 {
        let mut result = json!({"revision":revision,"nativeTraces":traces,"bvhBuilds":builds,"elapsedMs":start.elapsed().as_secs_f64()*1000.});
        if !labels.is_empty() {
            if let Some(best) = preview_winner {
                result["previewWinner"] = json!(best);
                result["previewCount"] = json!(preview_count);
            }
            let mut winner = 0;
            for i in 1..shots.len() {
                if shots[i]["score"].as_f64() > shots[winner]["score"].as_f64() {
                    winner = i
                }
            }
            result["winner"] = json!(winner);
            if winner_only {
                result
                    .as_object_mut()
                    .unwrap()
                    .append(shots[winner].as_object_mut().unwrap());
                return Ok(result);
            }
            result["renderId"] = shots[winner]["renderId"].clone();
        }
        let png = published[0].join("comparison.png");
        if let Err(e) = fs::write(&png, comparison.expect("multi-pass comparison")) {
            for path in published {
                let _ = fs::remove_dir_all(path);
            }
            return Err(e.to_string());
        }
        result["png"] = json!(png);
        result["shots"] = Value::Array(shots);
        return Ok(result);
    }
    Ok(
        json!({"revision":revision,"nativeTraces":1,"shots":shots,"elapsedMs":start.elapsed().as_secs_f64()*1000.}),
    )
}

type Delivery = (Vec<u8>, Vec<u8>, Value);

// Only accept filenames from the publisher, never paths from a disk manifest.
fn check_file(path: &std::path::Path, expected: &str) -> std::io::Result<()> {
    let mut file = fs::File::open(path)?;
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash)?;
    if format!("{:x}", hash.finalize()) != expected {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("Checksum mismatch for {}", path.display()),
        ));
    }
    Ok(())
}

fn publish(
    revision: i64,
    source: Value,
    mut receipt: Value,
    bytes: Vec<u8>,
    delivery: Option<Delivery>,
    args: &Value,
    staged: bool,
) -> Result<(Value, std::path::PathBuf), String> {
    let prefix = if staged {
        format!("r{revision}-save")
    } else {
        format!("r{revision}")
    };
    let dir = crate::output_dir("renders", &prefix).map_err(|e| e.to_string())?;
    let png = dir.join("render.png");
    let mut shot = receipt.clone();
    shot["id"] = json!(dir.file_name().unwrap().to_string_lossy());
    shot["time"] = json!(SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis());
    shot["scene"] = source;
    if !staged && delivery.is_none() {
        preview::seal(&mut shot, &bytes);
        receipt
            .as_object_mut()
            .unwrap()
            .shift_remove("previewRecipe");
    }
    let pending = dir.join("pending.json");
    let manifest = dir.join("delivery.json");
    use super::glb::review;
    let review_path = delivery
        .as_ref()
        .filter(|(_, _, meta)| meta["product"]["review"] == true)
        .map(|_| dir.join(review::FILE));
    // The gallery reads shot.json only after every requested file is complete.
    // Keep the exact normalized request before the manifest leaves memory.
    let saved_request = if staged {
        delivery.as_ref().map(|(_, _, m)| m["request"].clone())
    } else {
        None
    };
    let bundled = delivery.is_some();
    let publish = || -> std::io::Result<()> {
        fs::write(&png, &bytes)?;
        if let Some((editable, glb, mut metadata)) = delivery {
            let hash = |bytes: &[u8]| format!("{:x}", Sha256::digest(bytes));
            metadata["sha256"] = json!({"scene.json":hash(&editable),"render.png":hash(&bytes),"model.glb":hash(&glb)});
            fs::write(dir.join("scene.json"), editable)?;
            if let Some(path) = &review_path {
                metadata["review"] = json!(review::FILE);
                metadata["sha256"][review::FILE] = json!(review::write(path, &glb)?);
            }
            fs::write(dir.join("model.glb"), glb)?;
            let serialized = metadata.to_string();
            fs::write(&manifest, &serialized)?;
            check_file(&manifest, &hash(serialized.as_bytes()))?;
            for file in ["scene.json", "model.glb", "render.png"]
                .into_iter()
                .chain(review_path.as_ref().map(|_| review::FILE))
            {
                let expected = metadata["sha256"][file].as_str().ok_or_else(|| {
                    std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "Missing delivery checksum",
                    )
                })?;
                check_file(&dir.join(file), expected)?;
            }
        }
        fs::write(&pending, shot.to_string())?;
        fs::rename(&pending, dir.join("shot.json"))
    };
    if let Err(e) = publish() {
        let _ = fs::remove_dir_all(&dir);
        return Err(e.to_string());
    }
    if args["bundle"] == true {
        receipt = json!({"revision":revision,"manifest":manifest});
        if staged {
            receipt["besideManifest"] = json!(["model.glb", "render.png", "scene.json"]);
        }
    }
    if let Some(path) = review_path {
        receipt["review"] = json!(path);
        if staged {
            receipt["besideManifest"] =
                json!(["model.glb", "render.png", "scene.json", review::FILE]);
        }
    }
    if bundled {
        receipt["verifiedSha256"] = json!(true);
    }
    if let Some(request) = saved_request {
        receipt["_request"] = request;
    }
    receipt["renderId"] = shot["id"].take();
    if args["bundle"] != true || args["inline"] == true {
        receipt["png"] = json!(png);
    }
    Ok((receipt, dir))
}

pub fn list(
    revision: i64,
    include_scene: bool,
    committed: Option<&str>,
) -> Result<Value, Box<dyn std::error::Error>> {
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
        // A concurrent save can stage files for the same proposed revision.
        // Only the winning transaction's render ID belongs in the gallery.
        if id[prefix.len()..].starts_with("save-") && committed != Some(id) {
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
        shot.as_object_mut().unwrap().shift_remove("previewHash");
        shot.as_object_mut().unwrap().shift_remove("previewRecipe");
        if !include_scene {
            shot.as_object_mut().unwrap().remove("scene");
        }
        shot["png"] = json!(entry.path().join("render.png"));
        shots.push(shot);
    }
    shots.sort_by_key(|shot| shot["time"].as_u64());
    Ok(Value::Array(shots))
}

#[cfg(test)]
mod checksum_tests {
    use super::*;
    #[test]
    fn read_back_detects_wrong_expected_content() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
        let digest = format!("{:x}", Sha256::digest(include_bytes!("../../Cargo.toml")));
        check_file(&path, &digest).unwrap();
        assert_eq!(
            check_file(&path, &"0".repeat(64)).unwrap_err().kind(),
            std::io::ErrorKind::InvalidData
        );
    }
}
