//! One-axis detours for piecewise linear translations. Sweep world bounds
//! in the two transverse coordinates, then solve a bounded offset envelope.
use crate::mesh_packet::{integer, take};

struct Limit {
    a: f64,
    b: f64,
    start: f64,
    end: f64,
    upper: bool,
}

fn lerp(a: f64, b: f64, t: f64) -> f64 {
    if t == 1. {
        b
    } else {
        a + (b - a) * t
    }
}

// Intersect the active interval with the half-space f(t) >= 0.
fn clip(lo: &mut f64, hi: &mut f64, a: f64, b: f64) -> bool {
    if a < 0. && b < 0. {
        return false;
    }
    if a < 0. {
        *lo = lo.max(a / (a - b))
    }
    if b < 0. {
        *hi = hi.min(a / (a - b))
    }
    *lo <= *hi
}

// Each input row has moving min/max xyz then obstacle min/max xyz.
fn sweep(left: &[f64], right: &[f64], axis: usize, positive: bool, gap: f64) -> Option<Limit> {
    let (mut a, mut b) = (0., 1.);
    for k in 0..3 {
        if k == axis {
            continue;
        }
        for (high, low) in [(3 + k, 6 + k), (9 + k, k)] {
            if !clip(
                &mut a,
                &mut b,
                left[high] - left[low] + gap,
                right[high] - right[low] + gap,
            ) {
                return None;
            }
        }
    }
    let range = |p: &[f64]| {
        let high = p[9 + axis] - p[axis] + gap;
        let low = p[6 + axis] - p[3 + axis] - gap;
        if positive {
            (low, high)
        } else {
            (-high, -low)
        }
    };
    let ((l0, h0), (l1, h1)) = (range(left), range(right));
    // If we can remain behind this obstacle, it acts as a ceiling.
    // Otherwise pass completely on its far side.
    let upper = lerp(l0, l1, a) >= 0. && lerp(l0, l1, b) >= 0.;
    let (start, end) = if upper { (l0, l1) } else { (h0, h1) };
    Some(Limit {
        a,
        b,
        start,
        end,
        upper,
    })
}

fn solve(mut p: &[f64]) -> Option<Vec<[f64; 2]>> {
    if !p.iter().all(|v| v.is_finite() && v.abs() < 1e30) {
        return None;
    }
    let h = take(&mut p, 7)?;
    let n = integer(h[0])?;
    let pairs = integer(h[1])?;
    let axis = integer(h[2].abs())?.checked_sub(1)?;
    let (cap, speed, start, end) = (h[3], h[4], h[5], h[6]);
    if !(2..=600).contains(&n)
        || !(1..=64).contains(&pairs)
        || axis >= 3
        || cap <= 0.
        || speed <= 0.
        || start < 0.
        || end <= start
    {
        return None;
    }
    let gaps = take(&mut p, pairs)?;
    let stride = 1 + 12 * pairs;
    if gaps.iter().any(|g| *g <= 0.)
        || p.len() != n * stride
        || p[0] != 0.
        || p[(n - 1) * stride] < end
    {
        return None;
    }
    // Both anchors must be knots, otherwise a linear ramp can leak
    // outside the requested time window.
    for anchor in [start, end] {
        if !p.chunks_exact(stride).any(|frame| frame[0] == anchor) {
            return None;
        }
    }
    for frame in p.chunks_exact(stride) {
        for bounds in frame[1..].chunks_exact(6) {
            if (0..3).any(|k| bounds[k] > bounds[k + 3]) {
                return None;
            }
        }
    }
    let mut nodes: Vec<[f64; 3]> = Vec::new();
    for i in 1..n {
        let l = &p[(i - 1) * stride..i * stride];
        let r = &p[i * stride..(i + 1) * stride];
        if l[0] >= r[0] {
            return None;
        }
        let limits: Vec<_> = l[1..]
            .chunks_exact(12)
            .zip(r[1..].chunks_exact(12))
            .zip(gaps)
            .filter_map(|((x, y), g)| sweep(x, y, axis, h[2] > 0., *g))
            .collect();
        let mut knots = vec![0., 1.];
        for limit in &limits {
            knots.extend([limit.a, limit.b]);
        }
        knots.sort_unstable_by(f64::total_cmp);
        knots.dedup();
        for t in knots {
            let time = lerp(l[0], r[0], t);
            let mut lower = 0f64;
            let mut upper = if time <= start || time >= end {
                0.
            } else {
                cap
            };
            for limit in &limits {
                if t < limit.a || t > limit.b {
                    continue;
                }
                let bound = lerp(limit.start, limit.end, t);
                if limit.upper {
                    upper = upper.min(bound)
                } else {
                    lower = lower.max(bound)
                }
            }
            if let Some(last) = nodes.last_mut().filter(|x| x[0] == time) {
                last[1] = last[1].max(lower);
                last[2] = last[2].min(upper);
            } else {
                nodes.push([time, lower, upper])
            }
        }
    }
    // The smallest Lipschitz majorant is the maximum of cones from all
    // lower limits. Two linear passes propagate the cones in time order.
    for i in 1..nodes.len() {
        let [t, v, _] = nodes[i - 1];
        nodes[i][1] = nodes[i][1].max(v - speed * (nodes[i][0] - t));
    }
    for i in (0..nodes.len() - 1).rev() {
        let [t, v, _] = nodes[i + 1];
        nodes[i][1] = nodes[i][1].max(v - speed * (t - nodes[i][0]));
    }
    if nodes.iter().any(|x| x[1] > x[2]) {
        return Some(vec![]);
    }
    Some(nodes.into_iter().map(|[t, v, _]| [t, v]).collect())
}

pub fn run(packet: &mut [f64]) -> i32 {
    let Some(keys) = solve(packet) else { return -1 };
    if keys.is_empty() {
        return 1;
    }
    packet[0] = keys.len() as f64;
    for (row, key) in packet[1..].chunks_exact_mut(2).zip(keys) {
        row.copy_from_slice(&key)
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn crossing_between_knots_requires_clearance_and_ramp_time() {
        let mut packet = vec![2., 1., 3., 4., 10., 0., 1., 1.];
        for (t, x) in [(0., -6.), (1., 6.)] {
            packet.extend([
                t,
                x - 1.,
                -1.,
                -1.,
                x + 1.,
                1.,
                1.,
                -1.,
                -1.,
                -1.,
                1.,
                1.,
                1.,
            ])
        }
        assert_eq!(run(&mut packet.clone()), 1);
        packet[4] = 12.;
        assert_eq!(
            solve(&packet).unwrap(),
            vec![[0., 0.], [0.25, 3.], [0.75, 3.], [1., 0.]]
        );
        packet[2] = -3.;
        assert_eq!(run(&mut packet.clone()), 0);
        packet[5] = 0.1;
        assert_eq!(run(&mut packet.clone()), -1);
        packet[5] = 0.;
        packet.pop();
        assert_eq!(run(&mut packet), -1);
    }
}
