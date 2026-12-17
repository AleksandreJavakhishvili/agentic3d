//! Compare committed stills, optionally retracing the strongest local difference.
use super::sheet;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::Read};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn load((rev, id): (i64, String)) -> Result<(Value, Vec<u8>)> {
    if !id.starts_with(&format!("r{rev}-save-"))
        || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("Invalid delivery ID".into());
    }
    let dir = crate::home()?.join("renders").join(id);
    let mut manifest: Value =
        serde_json::from_reader(fs::File::open(dir.join("delivery.json"))?.take(1 << 20))?;
    if manifest["revision"] != rev {
        return Err("Delivery revision mismatch".into());
    }
    let mut request = manifest["request"].take();
    request
        .as_object_mut()
        .ok_or("Missing delivery request")?
        .shift_remove("label");
    let mut bytes = Vec::new();
    fs::File::open(dir.join("render.png"))?
        .take(80 << 20)
        .read_to_end(&mut bytes)?;
    if manifest["sha256"]["render.png"] != format!("{:x}", Sha256::digest(&bytes)) {
        return Err("Saved PNG checksum mismatch".into());
    }
    Ok((request, bytes))
}

fn detail(
    source: Value,
    request: &Value,
    x: usize,
    y: usize,
    samples: i64,
) -> Result<crate::display::Image> {
    let mut scene = super::parse(&source.to_string())?;
    let camera = &mut scene.camera.0;
    let [right, up, _] = super::basis(camera.eye, camera.target, 0.)?;
    let h = request["height"].as_f64().ok_or("Missing height")?;
    let w = request["width"].as_f64().ok_or("Missing width")?;
    let pitch = camera.span / h;
    for i in 0..3 {
        let delta =
            pitch * ((x as f64 + 32. - w * 0.5) * right[i] + (h * 0.5 - y as f64 - 32.) * up[i]);
        camera.eye[i] += delta;
        camera.target[i] += delta;
    }
    camera.span = 64. * pitch;
    let args = json!({"width":256,"height":256,"samples":samples,"sampleSeed":request["sampleSeed"],"toneMapping":request["toneMapping"],"sampler":"split","denoise":"guided","backend":"cpu"});
    let (options, receipt) = super::settings(&args)?;
    let frame = super::evaluate(&scene, Some(&source))?;
    let count = super::vertex_count(&frame)?;
    let (mut packet, shading) = super::encode(&scene, &source, frame, count, &options, &[])?;
    let (mut images, ..) = super::trace(
        &mut packet,
        shading,
        &options,
        &receipt,
        &[None],
        &[scene.exposure],
    )?;
    images
        .pop()
        .ok_or_else(|| "Missing comparison image".into())
}

// Keep both columns aligned with the detail pair. Average source pixels
// when shrinking so small highlights do not disappear between sample points.
fn overview(images: &[Vec<u8>; 2], w: usize, h: usize) -> Vec<u8> {
    let scale = w.max(h).max(256);
    let (width, height) = (w * 256 / scale, h * 256 / scale);
    let mut pixels = [24, 24, 24, 255u8].repeat(512 * height);
    for (side, image) in images.iter().enumerate() {
        for row in 0..height {
            for col in 0..width {
                let mut sum = [0u32; 4];
                let mut n = 0;
                for y in row * h / height..(row + 1) * h / height {
                    for x in col * w / width..(col + 1) * w / width {
                        let i = 4 * (y * w + x);
                        for c in 0..4 {
                            sum[c] += image[i + c] as u32;
                        }
                        n += 1;
                    }
                }
                let i = 4 * (row * 512 + side * 256 + (256 - width) / 2 + col);
                pixels[i..i + 4].copy_from_slice(&sum.map(|s| ((s + n / 2) / n) as u8));
            }
        }
    }
    pixels
}

pub fn compare(
    before: (i64, String),
    after: (i64, String),
    samples: Option<i64>,
    layout: &str,
    sources: impl FnOnce(&Value) -> Result<[Value; 2]>,
) -> Result<Value> {
    if !matches!(layout, "full" | "detail" | "both") || (layout == "full" && samples.is_some()) {
        return Err("Use full without detailSamples, detail or both".into());
    }
    let mut out = json!({"compareTo":before.0,"revision":after.0});
    let (request, a) = load(before)?;
    let (other, b) = load(after)?;
    if request != other {
        return Err("Use matching delivery settings for pixel comparison".into());
    }
    let dim = |key: &str| {
        request[key]
            .as_u64()
            .filter(|n| (64..=4096).contains(n))
            .map(|v| v as usize)
            .ok_or("Invalid comparison dimensions")
    };
    let (w, h) = (dim("width")?, dim("height")?);
    let decode = |bytes: Vec<u8>| -> Result<Vec<u8>> {
        let mut pixels = vec![0; w * h * 4];
        sheet::decode(&bytes, w as u32, h as u32, &mut pixels)?;
        Ok(pixels)
    };
    let images = [decode(a)?, decode(b)?];
    // Rank fixed tiles by total channel change so a single bright pixel
    // doesn't usually displace a coherent edit.
    let cols = w.div_ceil(16);
    let mut weights = vec![0u32; cols * h.div_ceil(16)];
    let mut changed = 0;
    for (i, (a, b)) in images[0]
        .chunks_exact(4)
        .zip(images[1].chunks_exact(4))
        .enumerate()
    {
        if a == b {
            continue;
        }
        changed += 1;
        weights[i / w / 16 * cols + (i % w) / 16] += a
            .iter()
            .zip(b)
            .map(|(x, y)| u32::from(x.abs_diff(*y)))
            .sum::<u32>();
    }
    out["changedPixels"] = json!(changed);
    if changed == 0 && layout == "detail" {
        return Ok(out);
    }
    let mut pixels = if layout == "detail" {
        Vec::new()
    } else {
        overview(&images, w, h)
    };
    if layout != "full" {
        let tile = weights
            .iter()
            .enumerate()
            .max_by_key(|(_, v)| **v)
            .unwrap()
            .0;
        let origin = |t: usize, n: usize| (16 * t + 8).saturating_sub(32).min(n - 64);
        let (x, y) = if changed == 0 {
            ((w - 64) / 2, (h - 64) / 2)
        } else {
            (origin(tile % cols, w), origin(tile / cols, h))
        };
        out["crop"] = json!({"x":x,"y":y,"width":64,"height":64,"scale":4});
        if let Some(samples) = samples {
            drop(images);
            let [a, b] = sources(&request)?;
            let mut buffer = vec![0; 256 * 256 * 4];
            let start = pixels.len();
            pixels.resize(start + 512 * 256 * 4, 0);
            for (side, source) in [a, b].into_iter().enumerate() {
                let (png, _) = detail(source, &request, x, y, samples)?;
                sheet::decode(&png, 256, 256, &mut buffer)?;
                for (row, line) in buffer.chunks_exact(1024).enumerate() {
                    let i = start + row * 2048 + side * 1024;
                    pixels[i..i + 1024].copy_from_slice(line);
                }
            }
            out["detailSamples"] = json!(samples);
        } else {
            for row in 0..256 {
                for image in &images {
                    let start = 4 * ((y + row / 4) * w + x);
                    for pixel in image[start..start + 256].chunks_exact(4) {
                        for _ in 0..4 {
                            pixels.extend_from_slice(pixel)
                        }
                    }
                }
            }
        }
    }
    let bytes = sheet::encode(&pixels, 512, (pixels.len() / 2048) as u32)?;
    let path = crate::output_dir("exports", "compare")?.join("comparison.png");
    fs::write(&path, bytes)?;
    out["png"] = json!(path);
    Ok(out)
}
