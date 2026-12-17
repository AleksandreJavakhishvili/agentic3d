//! Suppress isolated, high-variance diffuse samples before spatial filtering.
use super::Guide;

fn peak(p: [f32; 4]) -> f32 {
    p[0].max(p[1]).max(p[2])
}

pub(super) fn suppress(pixels: &mut [[f32; 4]], width: usize, guides: &[Guide]) {
    let height = pixels.len() / width;
    // Defer writes so a corrected pixel cannot change another's threshold.
    let mut corrections = Vec::new();
    for (i, &[a, b, c, z, id, variance]) in guides.iter().enumerate() {
        let center = peak(pixels[i]);
        // Zero denotes mixed coverage or grain, negative denotes specular.
        if id <= 0. || pixels[i][3] < 4. || center <= 0. || variance < 0.08 * center * center {
            continue;
        }
        let (x, y) = (i % width, i / width);
        let mut levels = [0f32; 8];
        let mut count = 0;
        for row in y.saturating_sub(1)..=(y + 1).min(height - 1) {
            for col in x.saturating_sub(1)..=(x + 1).min(width - 1) {
                let j = row * width + col;
                let [u, v, w, d, other, _] = guides[j];
                if j != i && id == other && (z - d).abs() <= 4. && a * u + b * v + c * w >= 0.95 {
                    levels[count] = peak(pixels[j]);
                    count += 1;
                }
            }
        }
        if count < 5 {
            continue;
        }
        let levels = &mut levels[..count];
        levels.sort_unstable_by(f32::total_cmp);
        // Preserve groups of bright samples. Allow local contrast above the upper quartile.
        let high = levels[count * 3 / 4];
        let limit = high + (high - levels[count / 4]).max(0.15 * high);
        if center > 1.25 * limit {
            corrections.push((i, limit / center));
        }
    }
    for (i, scale) in corrections {
        for channel in &mut pixels[i][..3] {
            *channel *= scale;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIFFUSE: Guide = [0., 0., 1., 5., 1., 0.];
    const HOT: [f32; 4] = [10., 5., 2.5, 24.];

    fn patch() -> ([[f32; 4]; 9], [Guide; 9]) {
        let mut pixels = [[1., 1., 1., 24.]; 9];
        pixels[4] = HOT;
        let mut guides = [DIFFUSE; 9];
        guides[4][5] = 90.;
        (pixels, guides)
    }

    #[test]
    fn isolated_diffuse_spike_keeps_hue_and_sample_count() {
        let (mut pixels, guides) = patch();
        suppress(&mut pixels, 3, &guides);
        assert_eq!(pixels[4], [1.15, 0.575, 0.2875, 24.]);
        assert_eq!(pixels[3], [1., 1., 1., 24.]);
    }

    #[test]
    fn preserve_stable_or_specular_peaks_and_thin_lines() {
        for id in [-2., 0., 1.] {
            let (mut pixels, mut guides) = patch();
            for g in &mut guides {
                g[4] = id;
            }
            if id == 1. {
                guides[4][5] = 0.;
            }
            suppress(&mut pixels, 3, &guides);
            assert_eq!(pixels[4], HOT);
        }
        let (mut pixels, guides) = patch();
        pixels[3] = HOT;
        pixels[5] = HOT;
        suppress(&mut pixels, 3, &guides);
        assert_eq!(pixels[4], HOT);
    }

    #[test]
    fn do_not_borrow_across_depth_material_or_normal_edges() {
        for (channel, value) in [(3, 12.), (4, 3.), (2, 0.)] {
            let (mut pixels, mut guides) = patch();
            for g in &mut guides[..4] {
                g[channel] = value;
            }
            suppress(&mut pixels, 3, &guides);
            assert_eq!(pixels[4], HOT);
        }
    }
}
