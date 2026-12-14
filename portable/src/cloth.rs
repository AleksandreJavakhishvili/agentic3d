//! Hanging flag in SI units, Z up. One tick is 1/120 s.
//! The 1.5 m × 1 m sheet starts at rest in the XZ plane (Y = 0).
//! Columns run from X = 0 to 1.5 m, rows from Z = 1 down to 0 m.
//! The entire top row stays fixed. Positive wind blows toward +Y.
//! This visual solver omits collisions and self-contact.

const DT: f64 = 1.0 / 120.0;
type Point = [f64; 3];

struct Link {
    a: usize,
    b: usize,
    rest: f64,
    stiffness: f64,
}

fn links(n: usize, dx: f64, dz: f64) -> Vec<Link> {
    let mut links = Vec::with_capacity(6 * n * n);
    for row in 1..n {
        for col in 0..n {
            let b = row * n + col;
            let mut connect = |a, rest, stiffness| {
                links.push(Link {
                    a,
                    b,
                    rest,
                    stiffness,
                })
            };
            // Warp and weft, both shear diagonals, then softer bend links.
            connect(b - n, dz, 1.0);
            if col > 0 {
                connect(b - 1, dx, 1.0);
                connect(b - n - 1, dx.hypot(dz), 0.6);
            }
            if col + 1 < n {
                connect(b - n + 1, dx.hypot(dz), 0.6);
            }
            if row >= 2 {
                connect(b - 2 * n, 2.0 * dz, 0.2);
            }
            if col >= 2 {
                connect(b - 2, 2.0 * dx, 0.2);
            }
        }
    }
    links
}

fn delta(a: Point, b: Point) -> (Point, f64) {
    let d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    (d, (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt())
}

fn project(points: &mut [Point], n: usize, link: &Link) {
    let Link {
        a,
        b,
        rest,
        stiffness,
    } = *link;
    let (d, length) = delta(points[a], points[b]);
    if length < 1e-12 {
        return;
    }
    // Only the first endpoint can be pinned. Free particles have equal mass.
    let weight = if a < n { 1.0 } else { 0.5 };
    // Over-relax to propagate tension faster across dense grids.
    let scale = 1.4 * stiffness * weight * (1.0 - rest / length);
    for k in 0..3 {
        let correction = scale * d[k];
        points[b][k] -= correction;
        if a >= n {
            points[a][k] += correction;
        }
    }
}

fn tether(points: &mut [Point], n: usize, dz: f64) {
    // Limit accumulated stretch on fine grids by the material distance
    // to the pin above each vertex. Shorter distances allow folds.
    for i in n..points.len() {
        let pin = points[i % n];
        let limit = (i / n) as f64 * dz;
        let (d, length) = delta(pin, points[i]);
        if length > limit {
            points[i] = std::array::from_fn(|k| pin[k] + d[k] * (limit / length));
        }
    }
}

/// Return packed XYZ triples in row-major order, n*n vertices per frame.
/// Samples tick zero, positive multiples of stride and the final tick once.
/// Returns None outside n = 8..=64, steps and stride = 1..=600, or
/// finite wind = -10..=10 m/s. Sampling does not affect integration.
pub fn simulate(n: usize, steps: usize, stride: usize, wind: f64) -> Option<Vec<f64>> {
    if !(8..=64).contains(&n)
        || !(1..=600).contains(&steps)
        || !(1..=600).contains(&stride)
        || !(-10.0..=10.0).contains(&wind)
    {
        return None;
    }
    let dz = 1.0 / (n - 1) as f64;
    let dx = 1.5 * dz;
    let links = links(n, dx, dz);
    let mut points: Vec<Point> = (0..n * n)
        .map(|i| [(i % n) as f64 * dx, 0.0, 1.0 - (i / n) as f64 * dz])
        .collect();
    let mut previous = points.clone();
    let mut output = Vec::with_capacity((1 + steps.div_ceil(stride)) * n * n * 3);
    output.extend_from_slice(points.as_flattened());

    for tick in 1..=steps {
        let time = tick as f64 * DT;
        for i in n..points.len() {
            // Damped Verlet with linear air drag (2/s) and traveling gusts
            // evaluated in material coordinates so folds don't shift phase.
            let x = (i % n) as f64 * dx;
            let depth = (i / n) as f64 * dz;
            let air = wind
                * (1.0
                    + 0.25 * (5.0 * x + 7.0 * depth - 9.0 * time).sin()
                    + 0.15 * (12.0 * x - 4.0 * depth + 6.0 * time).sin());
            let p = points[i];
            for k in 0..3 {
                points[i][k] += (1.0 - 2.0 * DT) * (p[k] - previous[i][k]);
            }
            points[i][1] += 2.0 * air * DT * DT;
            points[i][2] -= 9.81 * DT * DT;
            previous[i] = p;
        }

        tether(&mut points, n, dz);
        // Sweep both ways to reduce directional bias.
        for _ in 0..4 {
            for link in links.iter().chain(links.iter().rev()) {
                project(&mut points, n, link);
            }
        }
        tether(&mut points, n, dz);
        if tick % stride == 0 || tick == steps {
            output.extend_from_slice(points.as_flattened());
        }
    }
    Some(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::convert::TryInto;

    #[test]
    fn rejects_invalid_parameters_before_allocation() {
        for n in [0, 7, 65, usize::MAX] {
            assert!(simulate(n, 1, 1, 0.0).is_none());
        }
        for count in [0, 601, usize::MAX] {
            assert!(simulate(8, count, 1, 0.0).is_none());
            assert!(simulate(8, 1, count, 0.0).is_none());
        }
        for wind in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -10.01, 10.01] {
            assert!(simulate(8, 1, 1, wind).is_none());
        }
    }

    #[test]
    fn sampling_preserves_exact_ticks() {
        const FRAME: usize = 8 * 8 * 3;
        let all = simulate(8, 6, 1, 3.0).unwrap();
        assert_eq!(all.len(), 7 * FRAME);
        for (stride, ticks) in [(3, &[0, 3, 6][..]), (4, &[0, 4, 6]), (600, &[0, 6])] {
            let sampled = simulate(8, 6, stride, 3.0).unwrap();
            assert_eq!(sampled.len(), ticks.len() * FRAME);
            for (frame, &tick) in sampled.chunks_exact(FRAME).zip(ticks) {
                assert_eq!(frame, &all[tick * FRAME..(tick + 1) * FRAME]);
            }
        }
        assert_eq!(simulate(8, 1, 1, 3.0).unwrap(), all[..2 * FRAME]);
    }

    #[test]
    fn wind_mirrors_and_gravity_restores_the_sheet() {
        let forward = simulate(8, 600, 60, 10.0).unwrap();
        let reverse = simulate(8, 600, 60, -10.0).unwrap();
        for (a, b) in forward.chunks_exact(3).zip(reverse.chunks_exact(3)) {
            assert_eq!(a, [b[0], -b[1], b[2]]);
        }
        let tip = &forward[forward.len() - 3..];
        assert!(tip[1] > 0.4 && tip[2] > 0.1 && tip[2] < 1.0);
        let calm = simulate(8, 600, 600, 0.0).unwrap();
        assert!(calm[calm.len() - 2].abs() < 1e-10);
        assert!(calm[calm.len() - 1].abs() < 1e-5);
    }

    #[test]
    fn fine_grid_keeps_pins_and_limits_stretch() {
        let n = 64;
        let data = simulate(n, 120, 10, -10.0).unwrap();
        assert_eq!(&data[..3], &[0.0, 0.0, 1.0]);
        assert_eq!(&data[3 * n - 3..3 * n], &[1.5, 0.0, 1.0]);
        assert_eq!(&data[3 * n * n - 3..3 * n * n], &[1.5, 0.0, 0.0]);
        for frame in data.chunks_exact(n * n * 3) {
            assert_eq!(&frame[..3 * n], &data[..3 * n]);
            let point = |i: usize| frame[3 * i..3 * i + 3].try_into().unwrap();
            for i in n..n * n {
                let depth = (i / n) as f64 / (n - 1) as f64;
                let dz = 1.0 / (n - 1) as f64;
                assert!(delta(point(i - n), point(i)).1 <= 1.2 * dz);
                if i % n != 0 {
                    assert!(delta(point(i - 1), point(i)).1 <= 1.2 * 1.5 * dz);
                }
                assert!(delta(point(i % n), point(i)).1 <= depth + 1e-12);
            }
        }
    }
}
