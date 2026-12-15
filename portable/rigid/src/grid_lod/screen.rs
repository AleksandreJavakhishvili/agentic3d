//! Per-instance conservative screen-space displacement for standard game
//! cameras. One solve per draw. Header: pixel budget, focal scale in pixels,
//! perspective flag, near, far. Rows: model-view matrix, local sphere XYZR,
//! local error, previous reduced flag. Last field doubles as the output.
use crate::geometry::{length, vec3};
use crate::mesh_packet::transform;

fn bound(row: &[f64], focal: f64, perspective: bool, near: f64, far: f64) -> Option<f64> {
    if row.iter().any(|x| !x.is_finite()) || row[19] < 0. || row[20] < 0. {
        return None;
    }
    // The largest eigenvalue of A^T A cannot exceed its largest absolute
    // row sum. This remains conservative for nonuniform and sheared parents.
    let axes = [vec3(row), vec3(&row[4..]), vec3(&row[8..])];
    let stretch = axes
        .iter()
        .map(|a| axes.iter().map(|b| crate::dot(a, b).abs()).sum::<f64>())
        .fold(0., f64::max)
        .sqrt();
    let [x, y, z] = transform(row, &row[16..]);
    let radius = row[19] * stretch;
    let depth = -z - radius;
    if depth <= near || -z + radius >= far || !depth.is_finite() {
        return None;
    }
    let mut pixels = focal * stretch * row[20];
    if perspective {
        // Bound the projection Jacobian throughout the sphere, including
        // the effect of depth changes far from the optical axis.
        let radial = (length([x, y, 0.]) + radius) / depth;
        pixels *= (1. + radial * radial).sqrt() / depth;
    }
    pixels.is_finite().then_some(pixels)
}
pub(super) fn run(packet: &mut [f64]) -> i32 {
    if packet.len() < 5 || (packet.len() - 5) % 22 != 0 {
        return -1;
    }
    let (h, rows) = packet.split_at_mut(5);
    if h.iter().any(|v| !v.is_finite())
        || h[0] <= 0.
        || h[1] <= 0.
        || !matches!(h[2], 0. | 1.)
        || h[3] < 0.
        || h[4] <= h[3]
    {
        return -1;
    }
    for row in rows.chunks_exact_mut(22) {
        // Enter with headroom. Never keep a reduced mesh above budget.
        // Orthographic audit snapshots must be independent of sample order.
        let threshold = if h[2] == 0. || row[21] == 1. {
            h[0]
        } else {
            0.8 * h[0]
        };
        row[21] = if bound(row, h[1], h[2] == 1., h[3], h[4]).is_some_and(|v| v <= threshold) {
            1.
        } else {
            0.
        };
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn clipping_shear_and_off_axis_are_conservative() {
        let mut row = [0.; 22];
        row[0] = 1.;
        row[5] = 1.;
        row[10] = 1.;
        row[15] = 1.;
        row[14] = -10.;
        row[19] = 1.;
        row[20] = 0.01;
        let error = |r: &[f64]| bound(r, 100., true, 0.01, 100.);
        let center = error(&row).unwrap();
        assert!(center > 0.11 && center < 0.12);
        row[12] = 20.;
        assert!(error(&row).unwrap() > 2. * center);
        row[4] = 1.;
        assert!(bound(&row, 100., false, 0., 100.).unwrap() > 1.618);
        row[14] = -1.;
        assert!(error(&row).is_none());
        row[14] = -99.;
        assert!(error(&row).is_none());
    }
    #[test]
    fn hysteresis_respects_maximum() {
        let mut p = [0.; 27];
        p[..5].copy_from_slice(&[1., 1000., 1., 0.01, 100.]);
        p[5] = 1.;
        p[10] = 1.;
        p[15] = 1.;
        p[19] = -10.;

        for (error, expected) in [(0.009, 0.), (0.007, 1.), (0.009, 1.), (0.011, 0.)] {
            p[25] = error;
            assert_eq!(run(&mut p), 0);
            assert_eq!(p[26], expected);
        }
        assert_eq!(run(&mut p[..26]), -1);
    }
}
