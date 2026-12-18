//! Additional reconstruction for continuous surfaces in studio renders.
use super::Guide;

pub(super) fn smooth(
    src: &mut [[f32; 4]],
    tmp: &mut [[f32; 4]],
    width: usize,
    guides: &[Guide],
    rough_metals: &[bool],
) {
    pass(src, tmp, width, 1, guides, rough_metals);
    pass(tmp, src, width, width, guides, rough_metals);
}

fn pass(
    src: &[[f32; 4]],
    out: &mut [[f32; 4]],
    width: usize,
    stride: usize,
    guides: &[Guide],
    rough_metals: &[bool],
) {
    const MIN_SAMPLES: f32 = 8.;
    super::for_pixels(out, |i, pixel| {
        *pixel = src[i];
        let [a, b, c, z, id, noise] = guides[i];
        // Negative IDs start at -2. Never smooth polished metals or glass.
        let reflective = id <= -2. && rough_metals.get((-id) as usize - 2) == Some(&true);
        if (id <= 0. && !reflective) || noise <= 0. || pixel[3] < MIN_SAMPLES || width == 1 {
            return;
        }
        let (x, extent) = if stride == 1 {
            (i % width, width)
        } else {
            (i / width, src.len() / width)
        };
        let [r, g, blue, _] = *pixel;
        let energy = r * r + g * g + blue * blue;
        let (radius, alignment, cap) = if reflective {
            (4, 0.99, 0.10)
        } else {
            (10, 0.99999, 0.025)
        };
        let limit = (noise * 0.35).min((energy + 0.001) * cap);
        let mut delta = [0.; 3];
        let mut total = 1.;
        // A symmetric pair preserves linear gradients. Stop at the first
        // incompatible pair so a wide kernel cannot jump across a thin part.
        for step in 1..=x.min(extent - 1 - x).min(radius) {
            let l = i - step * stride;
            let h = i + step * stride;
            let matches = |j: usize| {
                let [u, v, w, d, other, _] = guides[j];
                id == other
                    && a * u + b * v + c * w > alignment
                    && (d - z).abs() < 10. * (step + 1) as f32
                    && src[j][3] >= MIN_SAMPLES
            };
            if !matches(l) || !matches(h) {
                break;
            }
            let mut diff = [0.; 3];
            let mut error = 0.;
            for k in 0..3 {
                let dl = src[l][k] - pixel[k];
                let dh = src[h][k] - pixel[k];
                diff[k] = dl + dh;
                error += dl * dl + dh * dh;
            }
            if error > 4. * limit {
                break;
            }
            let weight = (1. - step as f32 / (radius + 1) as f32) * limit / (limit + error + 1e-12);
            total += 2. * weight;
            for k in 0..3 {
                delta[k] += weight * diff[k];
            }
        }
        for k in 0..3 {
            pixel[k] += delta[k] / total;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLANE: Guide = [0., 0., 1., 10., 2., 0.05];

    #[test]
    fn studio_respects_finish_and_adaptive_sample_count() {
        let mut pixels = [[0.5, 0.5, 0.5, 16.]; 5];
        pixels[2][0] += 0.03;
        let mut out = pixels;
        let finishes = [false, true];
        for (id, count, blend) in [
            (-2., 16., false),
            (-2., 32., false),
            (-3., 32., true),
            (2., 16., true),
            (-3., 16., true),
            (-4., 16., false),
            (0., 16., false),
            (2., 8., true),
            (2., 7., false),
            (-3., 7., false),
        ] {
            let mut guide = PLANE;
            guide[4] = id;
            pixels[2][3] = count;
            pass(&pixels, &mut out, 5, 1, &[guide; 5], &finishes);
            assert_eq!(out[2][0] < pixels[2][0], blend);
            assert_eq!(out[2][3], count);
        }
    }

    #[test]
    fn preserves_linear_ramps_and_sample_counts() {
        let mut pixels: [[f32; 4]; 81] = std::array::from_fn(|i| {
            let x = (i % 9) as f32;
            let y = (i / 9) as f32;
            [0.5 + x / 512., 0.5 + y / 512., 0.25, 32. + x]
        });
        let original = pixels;
        smooth(&mut pixels, &mut [[0.; 4]; 81], 9, &[PLANE; 81], &[]);
        assert_eq!(pixels, original);
        pixels[40][0] += 0.01;
        smooth(&mut pixels, &mut [[0.; 4]; 81], 9, &[PLANE; 81], &[]);
        assert!((pixels[40][0] - original[40][0]).abs() < 0.002);
        assert_eq!(pixels[40][3], original[40][3]);
    }

    #[test]
    fn stops_at_a_single_barrier_in_either_direction() {
        for (axis, side) in [(1, 9), (9, 81)] {
            let mut src = vec![[0.5, 0.5, 0.5, 32.]; side];
            let i = side / 2;
            src[i + axis * 2][0] += 0.04;
            let mut out = src.clone();
            let mut guides = vec![PLANE; side];
            pass(&src, &mut out, 9, axis, &guides, &[]);
            assert!(out[i][0] > src[i][0]);
            for (field, value) in [(4, 3.), (4, 0.), (4, -2.), (2, 0.9), (3, 50.)] {
                guides[i + axis] = PLANE;
                guides[i + axis][field] = value;
                pass(&src, &mut out, 9, axis, &guides, &[]);
                assert_eq!(out[i], src[i]);
            }
            guides[i + axis] = PLANE;
            src[i + axis][0] = 0.;
            pass(&src, &mut out, 9, axis, &guides, &[]);
            assert_eq!(out[i], src[i]);
        }
    }

    #[test]
    fn leaves_uncertain_or_unsupported_centers_untouched() {
        let mut src = [[0.5, 0.5, 0.5, 32.]; 5];
        src[2][0] += 0.02;
        for (field, value) in [(4, -2.), (4, 0.), (5, 0.)] {
            let mut guide = PLANE;
            guide[field] = value;
            let mut out = [[0.; 4]; 5];
            pass(&src, &mut out, 5, 1, &[guide; 5], &[]);
            assert_eq!(out, src);
        }
        src[2][3] = 7.;
        let mut out = [[0.; 4]; 5];
        pass(&src, &mut out, 5, 1, &[PLANE; 5], &[]);
        assert_eq!(out, src);
    }
}
