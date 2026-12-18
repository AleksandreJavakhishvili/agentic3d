use serde_json::{json, Value};
pub mod meter;
mod outliers;
mod planar;

// Shared with the CPU bridge. Negative material IDs denote glass and metal.
pub type Guide = [f32; 6];

pub type Image = (Vec<u8>, Value);

// Interior noise determines the filter footprint even when silhouette
// samples are extended. Radiance is always scaled by the full budget.
pub fn filter_samples(samples: u32, options: &Value) -> u32 {
    if options["adaptive"] == "edges" {
        samples.div_ceil(2)
    } else {
        samples
    }
}

pub fn develop(
    mut pixels: Vec<[f32; 4]>,
    width: u32,
    height: u32,
    samples: u32,
    exposure: f64,
    options: &Value,
    guides: Option<&[Guide]>,
    meters: &[Option<meter::Meter>],
    rough_metals: &[bool],
) -> Result<Vec<Image>, String> {
    if pixels.is_empty() || pixels.len() as u64 != u64::from(width) * u64::from(height) {
        return Err("Incomplete render".into());
    }
    let adaptive = options["adaptive"] == true || options["adaptive"] == "edges";
    if guides.is_some_and(|g| g.len() != pixels.len()) {
        return Err("Incomplete surface guides".into());
    }
    let denoise = options["denoise"] == true || guides.is_some();
    let use_filmic = options["toneMapping"] == "filmic";
    let mut minimum = samples;
    let mut maximum = 0;
    let mut total = 0u64;
    for pixel in &mut pixels {
        let count = if adaptive {
            f64::from(pixel[3])
        } else {
            f64::from(samples)
        };
        if count.fract() != 0.0 || count < 1.0 || count > f64::from(samples) {
            return Err("Invalid native sample count".into());
        }
        let count = count as u32;
        minimum = minimum.min(count);
        maximum = maximum.max(count);
        total += u64::from(count);
        pixel[3] = count as f32;
        // Native backends scale even early-stopped pixels to the full sample sum.
        for channel in &mut pixel[..3] {
            if !channel.is_finite() {
                return Err("Nonfinite radiance".into());
            }
            if denoise {
                *channel = (f64::from(*channel) / f64::from(samples)).max(0.0) as f32;
            }
        }
    }

    let studio = options["denoise"] == "studio";
    if studio && guides.is_none() {
        return Err("Missing guides".into());
    }
    if denoise {
        let samples = filter_samples(samples, options);
        let mut fine = vec![[0.0; 4]; pixels.len()];
        let diffuse = matches!(
            options["denoise"].as_str(),
            Some("diffuse" | "smooth" | "studio")
        );
        if options["denoise"] == "robust" {
            outliers::suppress(&mut pixels, width as usize, guides.ok_or("Missing guides")?);
        }
        filter(
            &pixels,
            &mut fine,
            width as usize,
            1,
            diffuse,
            guides,
            studio,
        );
        filter(
            &fine,
            &mut pixels,
            width as usize,
            2,
            diffuse,
            guides,
            studio,
        );
        let high = studio && samples > 16;
        if high || (guides.is_some() && (2..=16).contains(&samples)) {
            let g = guides.ok_or("Missing guides")?;
            if high {
                retain_detail(&fine, &mut pixels, width as usize, g);
            }
            // Reuse the fine buffer for the wide diffuse pass.
            filter(&pixels, &mut fine, width as usize, 4, diffuse, guides, high);
            if studio || options["denoise"] == "smooth" {
                smooth_matte(&fine, &mut pixels, width as usize, g, high);
                if studio && samples >= 8 {
                    planar::smooth(&mut pixels, &mut fine, width as usize, g, rough_metals);
                }
            } else {
                pixels = fine;
            }
        }
    }

    let factor = |ev: f64| 0.73 * ev.exp2() / if denoise { 1. } else { f64::from(samples) };
    let encode = |[r, g, b, _]: [f32; 4], scale: f64| -> Result<[u8; 3], String> {
        let rgb = [r, g, b].map(|v| f64::from(v) * scale);
        let [r, g, b] = if use_filmic {
            filmic(rgb)
        } else {
            rgb.map(standard)
        };
        Ok([srgb(r)?, srgb(g)?, srgb(b)?])
    };
    // Each meter sees the same normalized, filtered radiance.
    meters
        .iter()
        .map(|meter| {
            let (exposure, metering) = if let Some(meter) = meter {
                if meter.mask.len() != pixels.len() {
                    return Err("Invalid exposure mask".into());
                }
                let (ev, report) = meter.choose(exposure, |ev, i| encode(pixels[i], factor(ev)))?;
                (ev, Some(report))
            } else {
                (exposure, None)
            };
            let factor = factor(exposure);
            let size = pixels.len() as f64;
            let mut rgba = Vec::with_capacity(pixels.len() * 4);
            let mut highlights = 0usize;
            let mut shadows = 0usize;
            let mut sum = 0.0;
            for &pixel in &pixels {
                let [r, g, b] = encode(pixel, factor)?;
                rgba.extend_from_slice(&[r, g, b, 255]);
                let peak = r.max(g).max(b);
                highlights += usize::from(peak >= 254);
                shadows += usize::from(peak <= 2);
                sum += luma(r.into(), g.into(), b.into());
            }
            let mut info = json!({
                "metrics": {
                    "width": width, "height": height, "meanLuma": sum / size,
                    "highlightFraction": highlights as f64 / size,
                    "shadowFraction": shadows as f64 / size,
                },
                "sampling": {
                    "minimum": minimum, "maximum": maximum,
                    "mean": total as f64 / size, "total": total,
                },
            });
            if let Some(report) = metering {
                info["metering"] = report;
            }
            let mut bytes = Vec::new();
            let mut encoder = png::Encoder::new(&mut bytes, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
            writer.write_image_data(&rgba).map_err(|e| e.to_string())?;
            writer.finish().map_err(|e| e.to_string())?;
            Ok((bytes, info))
        })
        .collect()
}

fn luma(r: f64, g: f64, b: f64) -> f64 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn standard(x: f64) -> f64 {
    let x = x.clamp(0.0, f64::INFINITY);
    let mapped = x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14);
    mapped.clamp(0.0, 1.0)
}

fn filmic(rgb: [f64; 3]) -> [f64; 3] {
    let [r, g, b] = rgb.map(|x| if x > 0.0 { x.min(1e10) } else { 0.0 });
    let peak = r.max(g).max(b);
    if peak == 0.0 {
        return [0.0; 3];
    }
    let signal = peak * (peak + 0.09);
    let white = signal / (signal + 0.235 * peak + 0.111);
    let common = r.min(g).min(b);
    let chroma = white / (1.0 + 0.85 * common + 0.1 * peak * luma(r, g, b));
    [r, g, b].map(|x| white - chroma * ((peak - x) / peak))
}

pub(crate) fn srgb(x: f64) -> Result<u8, String> {
    if !x.is_finite() {
        return Err("Nonfinite display value".into());
    }
    let encoded = if x <= 0.0031308 {
        12.92 * x
    } else {
        1.055 * x.powf(1.0 / 2.4) - 0.055
    };
    Ok((255.0 * encoded).round() as u8)
}

// Resolve a two-material boundary from adjacent unmixed radiance. Keep
// the ordinary filter when either material lacks local evidence.
fn resolve_edge(
    src: &[[f32; 4]],
    guides: &[Guide],
    i: usize,
    width: usize,
    high: bool,
) -> [f32; 4] {
    let [first, second, hits, _, _, _] = guides[i];
    let mut result = src[i];
    let fraction = hits / result[3];
    let (x, y) = (i % width, i / width);
    let mut weight = [0.; 2];
    let mut sums = [[0.; 3]; 2];
    for row in y.saturating_sub(1)..=(y + 1).min(src.len() / width - 1) {
        for col in x.saturating_sub(1)..=(x + 1).min(width - 1) {
            let j = row * width + col;
            let id = guides[j][4];
            let side = if id == first {
                0
            } else if id == second {
                1
            } else {
                continue;
            };
            let w = if row == y || col == x { 2. } else { 1. };
            weight[side] += w;
            for (channel, sum) in sums[side].iter_mut().enumerate() {
                *sum += src[j][channel] * w;
            }
        }
    }
    if weight[0] > 0. && weight[1] > 0. {
        // Preserve measured coverage. Let the raw result dominate as its
        // sample count grows and the local shading approximation becomes limiting.
        let strength = if high {
            0.85 * (16. / result[3]).min(1.).powi(2)
        } else {
            0.85
        };
        for (c, v) in result[..3].iter_mut().enumerate() {
            let estimate =
                fraction * sums[0][c] / weight[0] + (1. - fraction) * sums[1][c] / weight[1];
            *v += strength * (estimate - *v);
        }
    }
    result
}

// A stride of two can jump across thin reflections. Keep the fine pass
// at mixed or textured pixels and at discontinuities in reflective surfaces.
fn retain_detail(fine: &[[f32; 4]], out: &mut [[f32; 4]], width: usize, guides: &[Guide]) {
    for (i, &[a, b, c, _, id, _]) in guides.iter().enumerate() {
        if id > 0. || fine[i][3] <= 16. {
            continue;
        }
        let boundary = |j: usize| {
            let [u, v, w, _, other, _] = guides[j];
            id != other || a * u + b * v + c * w < 0.995
        };
        if id == 0.
            || (i >= width && boundary(i - width))
            || (i + width < guides.len() && boundary(i + width))
            || (i % width != 0 && boundary(i - 1))
            || (i % width + 1 < width && boundary(i + 1))
        {
            if guides[i][3] < 0. && fine[i][3] < 32. {
                let weight = (fine[i][3] - 16.) / 16.;
                for k in 0..3 {
                    out[i][k] += weight * (fine[i][k] - out[i][k]);
                }
            } else {
                out[i] = fine[i];
            }
        }
    }
}

// Recombine adjacent pixels after the strided passes. Restrict this final
// pass to noisy matte surfaces and preserve subpixel coverage at boundaries.
fn smooth_matte(
    src: &[[f32; 4]],
    dst: &mut [[f32; 4]],
    width: usize,
    guides: &[Guide],
    high_samples: bool,
) {
    let height = src.len() / width;
    for_pixels(dst, |i, pixel| {
        *pixel = src[i];
        let [a, b, c, z, id, variance] = guides[i];
        if id <= 0. || variance <= 0. || pixel[3] < 2. || (high_samples && pixel[3] <= 16.) {
            return;
        }
        let threshold = if high_samples { 0.997 } else { 0.98 };
        let [r, g, b0, _] = src[i];
        let (x, y) = (i % width, i / width);
        let mut delta = [0.; 3];
        let mut weight = 4.;
        for ny in y.saturating_sub(1)..=(y + 1).min(height - 1) {
            for nx in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                let j = ny * width + nx;
                let [u, v, w, d, other, noise] = guides[j];
                // ID 1 is the continuous analytic floor. At grazing angles
                // adjacent floor pixels may be many pixel widths apart in depth.
                if i == j
                    || id != other
                    || (id != 1. && (z - d).abs() > 4.)
                    || a * u + b * v + c * w < threshold
                {
                    continue;
                }
                let [nr, ng, nb, _] = src[j];
                let diff = [nr - r, ng - g, nb - b0];
                let error = diff[0] * diff[0] + diff[1] * diff[1] + diff[2] * diff[2];
                let limit = ((variance + noise.min(variance)) * 0.12)
                    .min((r * r + g * g + b0 * b0 + 0.01) * 0.08);
                let spatial = if x == nx || y == ny { 2. } else { 1. };
                let k = spatial * limit / (limit + error + 1e-12);
                weight += k;
                for ch in 0..3 {
                    delta[ch] += k * diff[ch];
                }
            }
        }
        for ch in 0..3 {
            pixel[ch] += delta[ch] / weight;
        }
    });
}

// Each pass reads a completed input buffer. Split only the destination,
// preserving the exact order of arithmetic within every pixel.
fn for_pixels(dst: &mut [[f32; 4]], f: impl Fn(usize, &mut [f32; 4]) + Sync) {
    let apply = |start: usize, chunk: &mut [[f32; 4]]| {
        for (offset, pixel) in chunk.iter_mut().enumerate() {
            f(start + offset, pixel);
        }
    };
    let workers = (dst.len() / 32768).min(8);
    if workers > 1 {
        let workers = workers.min(std::thread::available_parallelism().map_or(1, usize::from));
        if workers > 1 {
            let size = dst.len().div_ceil(workers);
            let complete = std::thread::scope(|scope| {
                let mut chunks = dst.chunks_mut(size);
                let first = chunks.next().unwrap();
                for (index, chunk) in chunks.enumerate() {
                    let apply = &apply;
                    if std::thread::Builder::new()
                        .spawn_scoped(scope, move || apply((index + 1) * size, chunk))
                        .is_err()
                    {
                        return false;
                    }
                }
                apply(0, first);
                true
            });
            if complete {
                return;
            }
        }
    }
    apply(0, dst)
}

// Match denoise.ts: accumulate in double precision and round to f32 between passes.
fn filter(
    src: &[[f32; 4]],
    dst: &mut [[f32; 4]],
    width: usize,
    step: usize,
    diffuse: bool,
    guides: Option<&[Guide]>,
    studio: bool,
) {
    let height = src.len() / width;
    let (bandwidth, floor) = match step {
        1 => (0.13, 0.065),
        2 => (0.018, 0.012),
        _ => (0., 0.012),
    };
    // Only the first pass sees independent samples.
    let confidence = |count: f64| {
        if step == 1 && count != 0.0 {
            count
        } else {
            1.0
        }
    };
    for_pixels(dst, |i, pixel| {
        let (x, y) = (i % width, i / width);
        // Keep the original two passes at silhouettes and contact boundaries.
        if step == 4
            && !guides.is_some_and(|g| {
                let id = g[i][4];
                id > 0.
                    && g[i][5] > 0.
                    && (x == 0 || g[i - 1][4] == id)
                    && (x + 1 == width || g[i + 1][4] == id)
                    && (y == 0 || g[i - width][4] == id)
                    && (y + 1 == height || g[i + width][4] == id)
            })
        {
            *pixel = match guides {
                Some(g) if diffuse && g[i][3] < 0. => resolve_edge(src, g, i, width, studio),
                _ => src[i],
            };
            return;
        }
        let [r, g, b, count] = src[i].map(f64::from);
        let energy = r * r + g * g + b * b;
        let mut total = 4.0 * confidence(count);
        if studio && step == 4 {
            total *= (count / 16.).max(1.).powi(2);
        }
        let mut delta = [0.0; 3];
        let top = y.checked_sub(step).unwrap_or(y);
        let left = x.checked_sub(step).unwrap_or(x);
        for ny in (top..=(y + step).min(height - 1)).step_by(step) {
            for nx in (left..=(x + step).min(width - 1)).step_by(step) {
                if nx == x && ny == y {
                    continue;
                }
                let [nr, ng, nb, samples] = src[ny * width + nx].map(f64::from);
                let (dr, dg, db) = (nr - r, ng - g, nb - b);
                let scale = energy + nr * nr + ng * ng + nb * nb + floor;
                let mut tolerance = bandwidth * scale;
                if let Some(guide) = guides {
                    let [a, b, c, z, id, variance] = guide[i];
                    if id != 0.0 {
                        let [u, v, w, d, other, neighbor] = guide[ny * width + nx];
                        if id != other || (z - d).abs() > 4.0 * step as f32 {
                            continue;
                        }
                        let alignment = a * u + b * v + c * w;
                        if id < 0.0 {
                            // Trust stable highlights. Only increase mixing if the
                            // measured error could account for the color difference.
                            if alignment < 0.80 {
                                continue;
                            }
                            // Dark samples can miss a rare reflection entirely. Let
                            // their neighbors supply evidence, but protect a steady
                            // bright center from a darker noisy neighbor.
                            let neighbor_energy = nr * nr + ng * ng + nb * nb;
                            let noise = f64::from(
                                variance
                                    + if energy > neighbor_energy {
                                        neighbor.min(variance)
                                    } else {
                                        neighbor
                                    },
                            );
                            // Keep dark reflections eligible for reconstruction.
                            // At higher counts reduce mixing in high-radiance
                            // regions where a few paths can dominate variance.
                            let extra = (count.min(samples) - 4.0).max(0.0);
                            let allowance = 1.0 / (1.0 + extra * energy.sqrt() / 32.0);
                            tolerance = tolerance
                                .max(noise * allowance * if step == 1 { 2.0 } else { 0.25 });
                        } else {
                            // At higher sample counts preserve curvature before
                            // recombining adjacent pixels on nearly flat surfaces.
                            let threshold = if studio && step == 2 && count > 16. {
                                0.99
                            } else {
                                0.95
                            };
                            if alignment < threshold {
                                continue;
                            }
                            if step == 4 {
                                let mid = guide[((ny + y) / 2) * width + (nx + x) / 2];
                                if mid[4] != id
                                    || (mid[3] - (z + d) * 0.5).abs() > 2.0
                                    || a * mid[0] + b * mid[1] + c * mid[2] < 0.95
                                {
                                    continue;
                                }
                                // The first two passes already reduce variance.
                                // Cap the influence of rare, very bright paths.
                                tolerance = (f64::from(variance) * 0.15).min(scale * 0.05);
                            } else {
                                let noise = if step == 1 { 4.0 } else { 0.8 };
                                tolerance =
                                    tolerance.max(scale * noise / count.min(samples).max(1.0));
                            }
                            // Noise estimates are for independent input samples.
                            // Discount them as the spatial support grows. The
                            // radiance cap limits bleeding across shadow edges.
                            if diffuse && count >= 2. && variance > 0. {
                                let (gain, cap) = match step {
                                    1 => (3., 1.),
                                    2 => (0.6, 0.35),
                                    _ => (0.12, 0.10),
                                };
                                let noise = f64::from(variance + neighbor.min(variance));
                                tolerance = tolerance.max((gain * noise).min(cap * scale));
                            }
                        }
                    }
                }
                let distance = (dr * dr + dg * dg + db * db) / tolerance;
                let squared = distance * distance;
                let spatial = if nx != x && ny != y { 1.0 } else { 2.0 };
                let weight = spatial * confidence(samples) / (1.0 + squared * squared);
                total += weight;
                delta[0] += weight * dr;
                delta[1] += weight * dg;
                delta[2] += weight * db;
            }
        }
        *pixel = [
            (r + delta[0] / total) as f32,
            (g + delta[1] / total) as f32,
            (b + delta[2] / total) as f32,
            src[i][3],
        ];
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn studio_boundary_estimate_fades_with_more_samples_and_needs_both_sides() {
        let mut previous = 1.;
        for n in [16., 17., 24., 32., 64.] {
            let pixels = [[1., 0., 0., n], [0., 0., 0., n], [0., 1., 0., n]];
            let mut guides = [[0.; 6]; 3];
            guides[0][4] = 1.;
            guides[1] = [1., 2., n / 2., -1., 0., 0.];
            guides[2][4] = 2.;
            let [r, g, b, samples] = resolve_edge(&pixels, &guides, 1, 3, n > 16.);
            assert!(r > 0. && r < previous);
            assert_eq!([g, b, samples], [r, 0., n]);
            if n == 17. {
                assert!(r > previous * 0.85);
            }
            previous = r;
            guides[2][4] = 3.;
            assert_eq!(resolve_edge(&pixels, &guides, 1, 3, n > 16.), pixels[1]);
        }
    }

    #[test]
    fn workers_preserve_absolute_indices_in_partial_rows() {
        for len in [7, 65537, 262151] {
            let mut output = vec![[0.; 4]; len];
            for_pixels(&mut output, |i, p| {
                p[0] = i as f32;
                p[1] = 1.;
            });
            assert!(output
                .iter()
                .enumerate()
                .all(|(i, p)| *p == [i as f32, 1., 0., 0.]));
        }
    }

    #[test]
    fn reflective_detail_respects_rows_and_sample_counts() {
        let metal = [0., 0., 1., 2., -2., 0.];
        let tilted = [1., 0., 0., 2., -2., 0.];
        let mut guides = [metal, metal, tilted, metal, metal, metal];
        guides[5][4] = 0.;
        let mut fine = [[1., 1., 1., 32.]; 6];
        fine[1][3] = 8.;
        let mut out = [[0.; 4]; 6];
        retain_detail(&fine, &mut out, 3, &guides);
        assert_eq!(out.map(|p| p[0]), [0., 0., 1., 0., 1., 1.]);
    }

    #[test]
    fn boundary_uses_observed_coverage_and_both_materials() {
        let red = [1., 0., 0., 8.];
        let blue = [0., 0., 1., 8.];
        let src = [red, [0., 0., 0., 8.], blue];
        let mut guides = [
            [0., 0., 1., 5., 2., 0.],
            [2., 3., 2., -1., 0., 0.],
            [0., 0., 1., 10., 3., 0.],
        ];
        let pass = |g: &[Guide], diffuse| {
            let mut dst = [[0.; 4]; 3];
            filter(&src, &mut dst, 3, 4, diffuse, Some(g), false);
            dst[1]
        };
        let out = pass(&guides, true);
        assert!((out[0] - 0.85 * 0.25).abs() < 1e-6);
        assert!((out[2] - 0.85 * 0.75).abs() < 1e-6);
        assert_eq!(out[3], 8.);
        assert_eq!(pass(&guides, false), src[1]);
        guides[2][4] = 4.;
        assert_eq!(pass(&guides, true), src[1]);
        guides[2][4] = 3.;
        guides[1][3] = 0.;
        assert_eq!(pass(&guides, true), src[1]);
    }

    #[test]
    fn diffuse_variance_controls_only_compatible_matte_samples() {
        let noisy = [0., 0., 1., 4., 1., 0.2];
        let stable = [0., 0., 1., 4., 1., 0.];
        let src = [[0.1, 0.1, 0.1, 8.], [0.6, 0.6, 0.6, 8.]];
        let pass = |center, other, diffuse| {
            let mut dst = [[0.; 4]; 2];
            filter(&src, &mut dst, 2, 1, diffuse, Some(&[center, other]), false);
            dst[0]
        };
        assert!(pass(noisy, noisy, true)[0] > pass(noisy, noisy, false)[0]);
        assert_eq!(pass(stable, noisy, true), pass(stable, noisy, false));
        for (field, value) in [(4, 2.), (3, 14.), (2, 0.)] {
            let mut other = noisy;
            other[field] = value;
            assert_eq!(pass(noisy, other, true), src[0]);
        }
        for id in [-1., 0.] {
            let mut guide = noisy;
            guide[4] = id;
            assert_eq!(pass(guide, guide, true), pass(guide, guide, false));
        }
        assert_eq!(pass(noisy, noisy, true)[3], 8.);
    }

    #[test]
    fn guides_smooth_noise_only_on_compatible_surfaces() {
        let src = [[0.04, 0.04, 0.04, 4.0], [0.14, 0.14, 0.14, 4.0]];
        let surface = [0., 0., 1., 10., 2., 0.];
        let pass = |guides: Option<&[Guide]>| {
            let mut dst = [[0.; 4]; 2];
            filter(&src, &mut dst, 2, 1, false, guides, false);
            dst
        };
        let guided = pass(Some(&[surface, surface]));
        assert!(guided[0][0] > pass(None)[0][0]);
        assert_eq!(guided[0][3], 4.);
        for other in [
            [0., 0., 1., 10., 3., 0.], // different material
            [0., 0., 1., 30., 2., 0.], // depth discontinuity
            [1., 0., 0., 10., 2., 0.], // normal discontinuity
        ] {
            assert_eq!(pass(Some(&[surface, other])), src);
        }
        assert_eq!(pass(Some(&[Guide::default(); 2])), pass(None));
        assert!(develop(
            src.to_vec(),
            2,
            1,
            4,
            0.,
            &json!({}),
            Some(&[surface]),
            &[None],
            &[]
        )
        .is_err());
    }

    #[test]
    fn studio_smooths_flat_patches_and_preserves_curvature() {
        let front = [0., 0., 1., 10., 2., 0.1];
        let side = [0.2, 0., 0.98, 10., 2., 0.1];
        let pixels = [
            [0.4, 0.3, 0.2, 32.],
            [0.45, 0.35, 0.25, 8.],
            [0.5, 0.4, 0.3, 32.],
        ];
        let guides = [front, front, side];
        let mut out = [[0.; 4]; 3];
        smooth_matte(&pixels, &mut out, 3, &guides, true);
        assert!(out[0][0] > pixels[0][0]);
        assert_eq!(out[1..], pixels[1..]);
        filter(&pixels, &mut out, 3, 2, true, Some(&guides), false);
        assert!(out[0][0] > pixels[0][0]);
        filter(&pixels, &mut out, 3, 2, true, Some(&guides), true);
        assert_eq!(out, pixels);
    }

    #[test]
    fn matte_reconstruction_preserves_edges_and_sample_counts() {
        let pixels = [[0.4, 0.3, 0.2, 16.], [0.45, 0.35, 0.25, 8.]];
        let surface = [0., 0., 1., 10., 2., 0.15];
        let pass = |a, b| {
            let mut out = [[0.; 4]; 2];
            smooth_matte(&pixels, &mut out, 2, &[a, b], false);
            out
        };
        let out = pass(surface, surface);
        assert!(out[0][0] > pixels[0][0] && out[1][0] < pixels[1][0]);
        assert_eq!([out[0][3], out[1][3]], [16., 8.]);
        for (index, value) in [(4, -2.), (4, 0.), (4, 3.), (3, 17.), (2, 0.5)] {
            let mut other = surface;
            other[index] = value;
            assert_eq!(pass(surface, other), pixels);
        }
        let mut stable = surface;
        stable[5] = 0.;
        assert_eq!(pass(stable, surface)[0], pixels[0]);
        for id in [-1., 0.] {
            let mut excluded = surface;
            excluded[4] = id;
            assert_eq!(pass(excluded, excluded), pixels);
        }
        let mut floor = surface;
        floor[4] = 1.;
        let mut farther = floor;
        farther[3] = 20.;
        assert_ne!(pass(floor, farther), pixels);
    }

    #[test]
    fn wide_pass_needs_a_noisy_diffuse_center_and_continuous_guide() {
        let diffuse = [0., 0., 1., 10., 2., 0.3];
        let mut pixels = [[0.2, 0.2, 0.2, 4.]; 5];
        pixels[4] = [0.24, 0.24, 0.24, 4.];
        let pass = |center, mid| {
            let mut dst = [[0.; 4]; 5];
            filter(
                &pixels,
                &mut dst,
                5,
                4,
                false,
                Some(&[center, diffuse, mid, diffuse, diffuse]),
                false,
            );
            dst[0]
        };
        assert!(pass(diffuse, diffuse)[0] > 0.2);
        for (field, value) in [(4, -2.), (4, 0.), (5, 0.)] {
            let mut center = diffuse;
            center[field] = value;
            assert_eq!(pass(center, diffuse), pixels[0]);
        }
        for (field, value) in [(4, 3.), (3, 20.)] {
            let mut mid = diffuse;
            mid[field] = value;
            assert_eq!(pass(diffuse, mid), pixels[0]);
        }
    }

    #[test]
    fn specular_noise_can_blend_without_erasing_a_stable_highlight() {
        let dark = [0.1, 0.1, 0.1, 4.];
        let bright = [1., 1., 1., 4.];
        let src = [dark, bright, dark];
        let surface = [0., 0., 1., 10., -2., 0.];
        let pass = |center, side| {
            let mut out = [[0.; 4]; 3];
            let guides = [side, center, side];
            filter(&src, &mut out, 3, 1, false, Some(&guides), false);
            out[1]
        };
        assert!(pass(surface, surface)[0] > 0.997);
        let mut noisy = surface;
        noisy[5] = 2.0;
        assert!(pass(surface, noisy)[0] > 0.997);
        let filtered = pass(noisy, surface);
        assert!(filtered[0] > dark[0] && filtered[0] < 0.75);
        assert_eq!(filtered[3], bright[3]);
        noisy[4] = -3.;
        assert_eq!(pass(noisy, surface), bright);
        noisy[4] = -2.;
        noisy[2] = 0.;
        noisy[0] = 1.;
        assert_eq!(pass(noisy, surface), bright);
    }

    fn decode(bytes: &[u8], width: u32, height: u32) -> Vec<u8> {
        let mut reader = png::Decoder::new(bytes).read_info().unwrap();
        let mut rgba = vec![0; reader.output_buffer_size()];
        let frame = reader.next_frame(&mut rgba).unwrap();
        assert_eq!((frame.width, frame.height), (width, height));
        assert_eq!(frame.color_type, png::ColorType::Rgba);
        assert_eq!(frame.bit_depth, png::BitDepth::Eight);
        rgba
    }

    #[test]
    fn defaults_ignore_alpha_and_measure_encoded_channels() {
        let pixels = vec![
            [-1.0, 0.0, 0.001, f32::NAN],
            [1.0, 0.5, 0.1, 0.0],
            [10.0, 0.0, 0.0, 1.0],
        ];
        let (png, info) = develop(pixels, 3, 1, 2, 1.0, &json!({}), None, &[None], &[])
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(
            decode(&png, 3, 1),
            [0, 0, 1, 255, 222, 189, 80, 255, 255, 0, 0, 255]
        );
        assert_eq!(
            info["sampling"],
            json!({"minimum":2,"maximum":2,"mean":2.0,"total":6})
        );
        let metrics = &info["metrics"];
        assert_eq!(metrics["width"], 3);
        assert_eq!(metrics["height"], 1);
        assert_eq!(metrics["highlightFraction"], 1.0 / 3.0);
        assert_eq!(metrics["shadowFraction"], 1.0 / 3.0);
        let expected = (0.2126 * 477.0 + 0.7152 * 189.0 + 0.0722 * 81.0) / 3.0;
        assert!((metrics["meanLuma"].as_f64().unwrap() - expected).abs() < 1e-12);
    }

    #[test]
    fn filmic_uses_full_sample_sum_for_stopped_pixels() {
        let pixels = vec![[4.0, 2.0, 0.0, 1.0], [4.0, 2.0, 0.0, 4.0]];
        let options = json!({"toneMapping":"filmic","adaptive":true});
        let (png, info) = develop(pixels, 1, 2, 4, 0.0, &options, None, &[None], &[])
            .unwrap()
            .pop()
            .unwrap();
        assert_eq!(decode(&png, 1, 2), [215, 160, 39, 255, 215, 160, 39, 255]);
        assert_eq!(
            info["sampling"],
            json!({"minimum":1,"maximum":4,"mean":2.5,"total":5})
        );
    }

    #[test]
    fn denoise_weights_by_count_then_filters_at_distance_two() {
        let pixels = vec![
            [0.04, 0.0, 0.0, 1.0],
            [0.072, 0.0, 0.0, 4.0],
            [0.1, 0.0, 0.0, 2.0],
            [0.14, 0.0, 0.0, 3.0],
            [0.18, 0.0, 0.0, 1.0],
            [0.12, 0.0, 0.0, 4.0],
        ];
        let options = json!({"adaptive":true,"denoise":true});
        let (png, _) = develop(pixels, 3, 2, 4, 0.0, &options, None, &[None], &[])
            .unwrap()
            .pop()
            .unwrap();
        let rgba = decode(&png, 3, 2);
        assert_eq!(
            rgba.iter().step_by(4).copied().collect::<Vec<_>>(),
            [23, 22, 23, 28, 28, 28]
        );
    }

    #[test]
    fn rejects_incomplete_frames_invalid_counts_and_nonfinite_radiance() {
        let options = json!({"adaptive":true});
        let render =
            |pixels| develop(pixels, 1, 1, 4, 0.0, &options, None, &[None], &[]).unwrap_err();
        assert_eq!(render(vec![]), "Incomplete render");
        for count in [0.0, 1.5, 5.0, f32::NAN] {
            assert_eq!(
                render(vec![[0.0, 0.0, 0.0, count]]),
                "Invalid native sample count"
            );
        }
        assert_eq!(
            render(vec![[0.0, f32::INFINITY, 0.0, 1.0]]),
            "Nonfinite radiance"
        );
    }
}
