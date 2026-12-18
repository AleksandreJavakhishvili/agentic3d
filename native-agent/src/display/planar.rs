//! Additional reconstruction for planar matte regions in studio renders.
use super::Guide;

pub(super) fn smooth(src: &mut [[f32; 4]], tmp: &mut [[f32; 4]], width: usize, guides: &[Guide]) {
    pass(src, tmp, width, 1, guides);
    pass(tmp, src, width, width, guides);
}

fn pass(src: &[[f32; 4]], out: &mut [[f32; 4]], width: usize, stride: usize, guides: &[Guide]) {
    const RADIUS: usize = 10;
    super::for_pixels(out, |i, pixel| {
        *pixel = src[i];
        let [a, b, c, z, id, noise] = guides[i];
        if id <= 0. || noise <= 0. || pixel[3] <= 16. || width == 1 {
            return;
        }
        let (x, extent) = if stride == 1 {
            (i % width, width)
        } else {
            (i / width, src.len() / width)
        };
        let [r, g, blue, _] = *pixel;
        let energy = r * r + g * g + blue * blue;
        let limit = (noise * 0.35).min((energy + 0.001) * 0.025);
        let mut delta = [0.; 3];
        let mut total = 1.;
        // A symmetric pair preserves linear gradients. Stop at the first
        // incompatible pair so a wide kernel cannot jump across a thin part.
        for step in 1..=x.min(extent - 1 - x).min(RADIUS) {
            let l = i - step * stride;
            let h = i + step * stride;
            let matches = |j: usize| {
                let [u, v, w, d, other, _] = guides[j];
                id == other
                    && a * u + b * v + c * w > 0.99999
                    && (d - z).abs() < 10. * (step + 1) as f32
                    && src[j][3] > 16.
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
            let weight = (1. - step as f32 / (RADIUS + 1) as f32) * limit / (limit + error + 1e-12);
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
    fn preserves_linear_ramps_and_sample_counts() {
        let mut pixels: [[f32; 4]; 81] = std::array::from_fn(|i| {
            let x = (i % 9) as f32;
            let y = (i / 9) as f32;
            [0.5 + x / 512., 0.5 + y / 512., 0.25, 32. + x]
        });
        let original = pixels;
        smooth(&mut pixels, &mut [[0.; 4]; 81], 9, &[PLANE; 81]);
        assert_eq!(pixels, original);
        pixels[40][0] += 0.01;
        smooth(&mut pixels, &mut [[0.; 4]; 81], 9, &[PLANE; 81]);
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
            pass(&src, &mut out, 9, axis, &guides);
            assert!(out[i][0] > src[i][0]);
            for (field, value) in [(4, 3.), (4, 0.), (4, -2.), (2, 0.9), (3, 50.)] {
                guides[i + axis] = PLANE;
                guides[i + axis][field] = value;
                pass(&src, &mut out, 9, axis, &guides);
                assert_eq!(out[i], src[i]);
            }
            guides[i + axis] = PLANE;
            src[i + axis][0] = 0.;
            pass(&src, &mut out, 9, axis, &guides);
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
            pass(&src, &mut out, 5, 1, &[guide; 5]);
            assert_eq!(out, src);
        }
        src[2][3] = 16.;
        let mut out = [[0.; 4]; 5];
        pass(&src, &mut out, 5, 1, &[PLANE; 5]);
        assert_eq!(out, src);
    }
}
