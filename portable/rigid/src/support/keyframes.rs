//! Project zero key offsets onto the sampled pressure-center half spaces
//! and per-key travel disks using Dykstra's algorithm. Every plane touches
//! at most six keys, even for irregular inertial sampling.
use super::{distance, edges, integer, take, Point};

struct Plane {
    normal: Point,
    bound: f64,
    dual: f64,
}
struct Sample {
    weights: Vec<(usize, f64)>,
    norm2: f64,
    planes: Vec<Plane>,
}

fn parse(mut data: &[f64]) -> Option<(usize, bool, f64, Vec<Sample>)> {
    let size = data.len();
    let h = take(&mut data, 6)?;
    let keys = integer(h[0])?;
    let frames = integer(h[4])?;
    let dynamic = integer(h[5])?;
    if !(1..=1024).contains(&keys)
        || !(2..=600).contains(&frames)
        || integer(h[1])? > 1
        || h[2] < 0.
        || h[3] <= 0.
        || dynamic > 1
        || frames <= 2 * dynamic
    {
        return None;
    }
    let tie = h[1] == 1. && keys > 1;
    let input = take(&mut data, 4 * frames)?;
    let mut times = Vec::new();
    let mut basis = Vec::new();
    for row in input.chunks_exact(4) {
        if times.last().is_some_and(|t| *t >= row[0]) || !(0.0..=1.0).contains(&row[3]) {
            return None;
        }
        times.push(row[0]);
        let index = |x| {
            let i = integer(x)?;
            (i < keys).then_some(if tie && i == keys - 1 { 0 } else { i })
        };
        basis.push([(index(row[1])?, 1. - row[3]), (index(row[2])?, row[3])]);
    }
    let mut samples = Vec::new();
    for i in dynamic..frames - dynamic {
        let record = take(&mut data, 4)?;
        let n = integer(record[1])?;
        if !(3..=256).contains(&n) {
            return None;
        }
        let load = [record[2], record[3]];
        let polygon: Vec<Point> = take(&mut data, n * 2)?
            .chunks_exact(2)
            .map(|p| [p[0], p[1]])
            .collect();
        let mut weights: Vec<(usize, f64)> = Vec::new();
        let mut add = |frame: usize, factor: f64| {
            for (k, w) in basis[frame] {
                if let Some((_, a)) = weights.iter_mut().find(|(j, _)| *j == k) {
                    *a += factor * w;
                } else {
                    weights.push((k, factor * w));
                }
            }
        };
        add(i, 1.);
        // Translating every load by d changes the pressure center by
        // d - (mass * mean height / normal force) * d''. Record 0 includes
        // the mm/s² to m/s² conversion. Vertical motion is held fixed.
        if dynamic == 1 {
            let l = times[i] - times[i - 1];
            let r = times[i + 1] - times[i];
            let b = 2. * record[0] / (l + r);
            add(i - 1, -b / l);
            add(i, b / l + b / r);
            add(i + 1, -b / r);
        }
        let norm2: f64 = weights.iter().map(|(_, w)| w * w).sum();
        if !(norm2 > 0. && norm2.is_finite()) {
            return None;
        }
        let mut planes = Vec::new();
        for (a, b) in edges(&polygon) {
            let len = (a[0] - b[0]).hypot(a[1] - b[1]);
            let normal = [(a[1] - b[1]) / len, (b[0] - a[0]) / len];
            let bound = h[2] - distance(a, b, load);
            if !bound.is_finite() || !len.is_finite() {
                return None;
            }
            planes.push(Plane {
                normal,
                bound,
                dual: 0.,
            });
        }
        samples.push(Sample {
            weights,
            norm2,
            planes,
        });
    }
    // Extra output space for a densely keyed but sparsely sampled clip.
    (data.is_empty() || size == 2 * keys && data.iter().all(|v| *v == 0.))
        .then_some((keys, tie, h[3], samples))
}

// Header [key count, loop, margin, travel limit, frame count, inertial],
// key bases [seconds, left, right, mix], then [factor, n, loadXY, hullXY...].
// The leading 2*keys slots hold output XY pairs.
pub fn run(packet: &mut [f64]) -> i32 {
    if !packet.iter().all(|x| x.is_finite()) {
        return -1;
    }
    let Some((keys, tie, limit, mut samples)) = parse(packet) else {
        return -1;
    };
    if packet.len() < 2 * keys {
        return -1;
    }
    let mut x = vec![[0.; 2]; keys];
    let mut disks = x.clone();
    let work: usize = keys
        + samples
            .iter()
            .map(|s| s.planes.len() * s.weights.len())
            .sum::<usize>();
    for _ in 0..(30_000_000 / work).min(4096) {
        let mut peak = 0f64;
        for s in &mut samples {
            for plane in &mut s.planes {
                let dot: f64 = s
                    .weights
                    .iter()
                    .map(|&(k, w)| w * (x[k][0] * plane.normal[0] + x[k][1] * plane.normal[1]))
                    .sum();
                let gap = plane.bound - dot;
                let change = (gap / s.norm2).max(-plane.dual);
                if !gap.is_finite() || !change.is_finite() {
                    return -1;
                }
                if change == 0. {
                    continue;
                }
                peak = peak.max(gap.abs().min(change.abs() * s.norm2));
                plane.dual += change;
                for &(k, w) in &s.weights {
                    x[k][0] += change * w * plane.normal[0];
                    x[k][1] += change * w * plane.normal[1];
                }
            }
        }
        for (v, dual) in x.iter_mut().zip(&mut disks) {
            let y = [v[0] + dual[0], v[1] + dual[1]];
            let len = y[0].hypot(y[1]);
            if !len.is_finite() {
                return -1;
            }
            let scale = if len > limit { limit / len } else { 1. };
            for axis in 0..2 {
                let next = y[axis] * scale;
                peak = peak.max((v[axis] - next).abs());
                v[axis] = next;
                dual[axis] = y[axis] - next;
            }
        }
        if peak < 1e-11 {
            if tie {
                x[keys - 1] = x[0];
            }
            for (dst, v) in packet.chunks_exact_mut(2).zip(x) {
                dst.copy_from_slice(&v);
            }
            return 0;
        }
    }
    -2
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opposing_samples_and_limits() {
        let mut input = vec![2., 0., 1., 5., 2., 0., 0., 0., 0., 0., 1., 1., 1., 0.];
        for x in [-6., 6.] {
            input.extend([0., 4., x, 0., -4., -4., 4., -4., 4., 4., -4., 4.]);
        }
        let mut short = input.clone();
        short.pop();
        assert_eq!(run(&mut short), -1);
        let mut bounded = input.clone();
        bounded[3] = 2.;
        assert_eq!(run(&mut bounded), -2);
        assert_eq!(run(&mut input), 0);
        assert_eq!(input[..4], [3., 0., -3., 0.]);
    }
}
