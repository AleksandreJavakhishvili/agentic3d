//! Rigid glTF playback in metres. Nodes arrive parent-first, with local
//! bounds and T/R/S channels. No scene-authoring transforms are consulted.
use crate::geometry::{add, dot, length, rotate, scale, sub, vec3, V};
use crate::mesh_packet::{integer, take};
use crate::motion::normalize;

use crate::mesh_packet::Track;
impl<'a> Track<'a> {
    fn rotation(p: &mut &'a [f64]) -> Option<Self> {
        let track = Self::channels(p, 4)?;
        if track
            .values
            .chunks_exact(4)
            .any(|q| (q.iter().map(|v| v * v).sum::<f64>() - 1.).abs() > 0.001)
        {
            return None;
        }
        Some(track)
    }
    // Bound angular travel through every intervening quaternion knot.
    // Comparing only the two observation poses can miss a full turn.
    fn angular_travel(&self, start: f64, end: f64) -> f64 {
        if self.times.len() == 1 {
            return 0.;
        }
        let mut prev = normalize(self.sample(start));
        let mut travel = 0.;
        let lo = self.times.partition_point(|&t| t <= start);
        let hi = self.times.partition_point(|&t| t < end);
        for time in self.times[lo..hi].iter().copied().chain([end]) {
            let q = normalize(self.sample(time));
            let dot: f64 = prev.iter().zip(q).map(|(a, b)| a * b).sum();
            travel += 2. * dot.abs().min(1.).acos();
            prev = q;
        }
        travel
    }
    fn sample<const N: usize>(&self, time: f64) -> [f64; N] {
        let (i, j, t) = self.interval(time);
        let a: [f64; N] = std::array::from_fn(|k| self.values[i * N + k]);
        if i == j {
            return a;
        }
        let b = &self.values[j * N..][..N];
        let (mut l, mut r) = (1. - t, t);
        if N == 4 {
            let dot: f64 = a.iter().zip(b).map(|(x, y)| x * y).sum();
            if dot.abs() < 0.999999 {
                let angle = dot.abs().acos();
                l = (l * angle).sin() / angle.sin();
                r = (r * angle).sin() / angle.sin();
            }
            if dot < 0. {
                r = -r;
            }
        }
        std::array::from_fn(|k| a[k] * l + b[k] * r)
    }
}
struct Node<'a> {
    parent: usize,
    center: V,
    half: V,
    position: Track<'a>,
    rotation: Track<'a>,
    size: Track<'a>,
}
#[derive(Clone, Copy)]
struct Frame {
    origin: V,
    axes: [V; 3],
}
impl Frame {
    fn at(&self, mut p: V, v: V) -> V {
        for (axis, d) in self.axes.iter().zip(v) {
            p = add(p, *axis, d);
        }
        p
    }
    fn center(&self, n: &Node) -> V {
        self.at(self.origin, n.center)
    }
    fn end(&self, n: &Node, axis: usize, sign: f64) -> V {
        add(self.center(n), self.axes[axis], sign * n.half[axis])
    }
    // Lowest point of the transformed bounds in glTF world Y.
    fn bottom(&self, n: &Node) -> f64 {
        self.center(n)[1]
            - (0..3)
                .map(|k| self.axes[k][1].abs() * n.half[k])
                .sum::<f64>()
    }
    // For rigid geometry the norm of the affine displacement is convex.
    // Its maximum over the box occurs at a corner and bounds all mesh points.
    fn drift(&self, n: &Node, start: Frame) -> f64 {
        self.box_drift(n.center, n.half, start)
    }
    fn box_drift(&self, center: V, half: V, start: Frame) -> f64 {
        let mut peak = 0f64;
        for mask in 0..8 {
            let p = std::array::from_fn(|k| {
                center[k]
                    + if mask & (1 << k) == 0 {
                        half[k]
                    } else {
                        -half[k]
                    }
            });
            peak = peak.max(length(sub(
                self.at(self.origin, p),
                start.at(start.origin, p),
            )));
        }
        peak
    }
}
const ID: Frame = Frame {
    origin: [0.; 3],
    axes: [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]],
};
pub(crate) mod compare;
pub(crate) mod interval;

fn read_nodes<'a>(p: &mut &'a [f64], count: usize) -> Option<Vec<Node<'a>>> {
    let mut nodes = Vec::new();
    for i in 0..count {
        let record = take(p, 7)?;
        let parent = integer(record[0])?;
        let lo = vec3(&record[1..]);
        let hi = vec3(&record[4..]);
        let half = scale(sub(hi, lo), 0.5);
        if parent > i || half.iter().any(|v| *v < 0.) {
            return None;
        }
        nodes.push(Node {
            parent,
            center: add(lo, half, 1.),
            half,
            position: Track::channels(p, 3)?,
            rotation: Track::rotation(p)?,
            size: Track::channels(p, 3)?,
        });
    }
    Some(nodes)
}
fn place(parent: Frame, n: &Node, time: f64) -> Option<Frame> {
    let origin = parent.at(parent.origin, n.position.sample(time));
    let q = normalize(n.rotation.sample(time));
    let s = n.size.sample::<3>(time);
    let axes = std::array::from_fn(|k| parent.at([0.; 3], rotate(q, scale(ID.axes[k], s[k]))));
    if origin
        .iter()
        .chain(axes.iter().flatten())
        .any(|x| !x.is_finite() || x.abs() > 1e20)
        || axes.iter().any(|&v| length(v) == 0.)
    {
        return None;
    }
    Some(Frame { origin, axes })
}
fn bend_offset(root: V, middle: V, tip: V, pole: V) -> Option<f64> {
    let axis = sub(tip, root);
    let span = length(axis);
    let norm = length(pole);
    if !span.is_finite() || span <= 1e-12 || !norm.is_finite() || norm <= 0. {
        return None;
    }
    let axis = scale(axis, 1. / span);
    let pole = scale(pole, 1. / norm);
    let dir = add(pole, axis, -dot(&axis, &pole));
    let size = length(dir);
    if size <= 1e-10 {
        return None;
    }
    let value = dot(&sub(middle, root), &dir) / size;
    value.is_finite().then_some(value)
}

// [node count, sample count, rule count, tolerance mm, sample times...],
// nodes [parent (0 = root), min, max, three (count, step, times, values)],
// rules [kind, object, joint A, joint B] using one-based indices.
// Kinds 3 and 4 replace joint indices with inclusive first/last sample
// indices. Kind 4 also requires ground contact. Kind 5 prevents sinking
// through the same ground plane anywhere in the clip.
fn measure(mut p: &[f64], xyz: bool) -> Option<Vec<f64>> {
    if !p.iter().all(|v| v.is_finite()) {
        return None;
    }
    let h = take(&mut p, 4)?;
    let (count, steps, rules) = (integer(h[0])?, integer(h[1])?, integer(h[2])?);
    if !(1..=4096).contains(&count)
        || !(2..=30001).contains(&steps)
        || !(1..=4096).contains(&rules)
        || h[3] < 0.
        || (count + rules) * steps > 4_000_000
    {
        return None;
    }
    let times = take(&mut p, steps)?;
    if times[0] != 0. || times.windows(2).any(|w| w[0] >= w[1]) {
        return None;
    }
    let nodes = read_nodes(&mut p, count)?;
    // Kind 6 stores [sample index, point index]. Target centers in
    // authoring millimetres (Z up) follow the fixed-size rules.
    let records = take(&mut p, 4 * rules)?;
    // An all-7 packet requests selected transforms in authoring coordinates
    // for support analysis. Reserve output after the input records.
    let capture = records[0] == 7.;
    let targets = records.chunks_exact(4).filter(|v| v[0] == 6.).count();
    let spans = records.chunks_exact(4).filter(|v| v[0] == 8.).count();
    let views = records.chunks_exact(4).filter(|v| v[0] == 9.).count();
    let bends = records.chunks_exact(4).filter(|v| v[0] == 10.).count();
    let size = if capture {
        if steps > 4096 || steps * rules > 128 * 600 || !records.chunks_exact(4).all(|r| r[0] == 7.)
        {
            return None;
        }
        16 * steps * rules
    } else {
        if rules > 256 {
            return None;
        }
        3 * targets + 6 * spans + 9 * views + 5 * bends
    };
    if p.len() != size {
        return None;
    }
    // Capture field 2 requests a spin check including parent rotations.
    let spin = capture && records.chunks_exact(4).any(|r| r[2] == 1.);
    let mut travel = vec![0.; count + 1];
    let mut world = vec![ID; count + 1];
    let mut start = world.clone();
    let span_values = if xyz { 3 * spans } else { spans };
    let mut out = vec![
        0.;
        if capture {
            size
        } else {
            4 * rules + span_values + views + bends
        }
    ];
    let mut extrema = vec![[(f64::INFINITY, f64::NEG_INFINITY); 3]; spans];
    let mut anchors = vec![ID; rules];
    let mut links = vec![(0usize, 1.); rules];
    for (step, &time) in times.iter().enumerate() {
        for (i, n) in nodes.iter().enumerate() {
            if spin && step > 0 {
                travel[i + 1] = travel[n.parent] + n.rotation.angular_travel(times[step - 1], time);
            }
            let parent = world[n.parent];
            world[i + 1] = place(parent, n, time)?;
        }
        if step == 0 {
            start.copy_from_slice(&world);
        }
        let mut span = 0;
        for (r, rule) in records.chunks_exact(4).enumerate() {
            let idx = |x| {
                let k = integer(x)?;
                (k > 0 && k <= count).then_some(k)
            };
            let id = idx(rule[1])?;
            let f = world[id];
            let n = &nodes[id - 1];
            if capture {
                if rule[2] == 1. && travel[id] >= std::f64::consts::PI - 1e-7 {
                    return Some(Vec::new());
                }
                let offset = 16 * (step * rules + r);
                let dst = &mut out[offset..offset + 16];
                // Keep mesh coordinates local. Convert only the world basis
                // from glTF metres (Y up) to millimetres (Z up).
                for (column, [x, y, z]) in dst
                    .chunks_exact_mut(4)
                    .zip(f.axes.into_iter().chain([f.origin]))
                {
                    column[..3].copy_from_slice(&[1000. * x, -1000. * z, 1000. * y]);
                }
                dst[15] = 1.;
                continue;
            }
            let err = match integer(rule[0])? {
                0 => {
                    let a = idx(rule[2])?;
                    let b = idx(rule[3])?;
                    if a == id || b == id || a == b {
                        return None;
                    }
                    let (x, y) = (
                        world[a].center(&nodes[a - 1]),
                        world[b].center(&nodes[b - 1]),
                    );
                    let gap = |k, sign: f64| {
                        length(sub(f.end(n, k, sign), x)).max(length(sub(f.end(n, k, -sign), y)))
                    };
                    if step == 0 {
                        let k = (0..3).max_by(|&i, &j| {
                            (length(f.axes[i]) * n.half[i])
                                .total_cmp(&(length(f.axes[j]) * n.half[j]))
                        })?;
                        if n.half[k] <= 0. {
                            return None;
                        }
                        links[r] = (k, if gap(k, 1.) < gap(k, -1.) { 1. } else { -1. });
                    }
                    gap(links[r].0, links[r].1)
                }
                1 => f.drift(n, start[id]),
                2 => {
                    if step + 1 != steps {
                        continue;
                    }
                    f.drift(n, start[id])
                }
                3 | 4 => {
                    let first = integer(rule[2])?;
                    let last = integer(rule[3])?;
                    if first >= last || last >= steps {
                        return None;
                    }
                    if step < first || step > last {
                        continue;
                    }
                    if step == first {
                        anchors[r] = f;
                        out[4 * r + 1] = time;
                    }
                    let drift = f.drift(n, anchors[r]);
                    if rule[0] == 4. {
                        drift.max(f.bottom(n).abs())
                    } else {
                        drift
                    }
                }
                5 => (-f.bottom(n)).max(0.),
                6 => {
                    let at = integer(rule[2])?;
                    let point = integer(rule[3])?;
                    if at >= steps || point >= targets {
                        return None;
                    }
                    if step != at {
                        continue;
                    }
                    out[4 * r + 1] = time;
                    let [x, y, z] = vec3(&p[3 * point..]);
                    length(sub(f.center(n), scale([x, z, -y], 0.001)))
                }
                // Excursion records follow all waypoint triples. Each is an
                // authoring axis, local glTF vertex, and acceptable range (mm).
                8 => {
                    let i = span;
                    span += 1;
                    let first = integer(rule[2])?;
                    let last = integer(rule[3])?;
                    let data = &p[3 * targets + 6 * i..];
                    let axis = integer(data[0])?;
                    if axis > 2
                        || first >= last
                        || last >= steps
                        || data[4] < 0.
                        || data[5] < data[4]
                    {
                        return None;
                    }
                    if step < first || step > last {
                        continue;
                    }
                    let point = vec3(&data[1..]);
                    // Convert once from glTF Y-up to authoring Z-up. Each
                    // axis can reach its extrema at different sample times.
                    let [x, y, z] = f.at(f.origin, point);
                    for ((lo, hi), value) in extrema[i].iter_mut().zip([x, -z, y]) {
                        if !value.is_finite() {
                            return None;
                        }
                        *lo = lo.min(value);
                        *hi = hi.max(value);
                    }
                    if step != last {
                        continue;
                    }
                    let ranges = extrema[i].map(|(lo, hi)| (hi - lo) * 1000.);
                    if !ranges.iter().all(|v| v.is_finite()) {
                        return None;
                    }
                    let distance = ranges[axis];
                    if xyz {
                        let offset = 4 * rules + 3 * i;
                        out[offset..offset + 3].copy_from_slice(&ranges);
                    } else {
                        out[4 * rules + i] = distance;
                    }
                    out[4 * r + 1] = time;
                    (data[4] - distance).max(distance - data[5]).max(0.) * 0.001
                }
                // Orthographic distance in the view plane. Keep the lowest
                // sampled value and its time even for a passing threshold.
                9 => {
                    let i = integer(rule[2])?;
                    if i >= views || rule[3] < 0. {
                        return None;
                    }
                    let data = &p[3 * targets + 6 * spans + 9 * i..];
                    let view = vec3(data);
                    let norm = length(view);
                    if norm <= 0. || !norm.is_finite() {
                        return None;
                    }
                    let dir = scale(view, 1. / norm);
                    let delta = f.at([0.; 3], sub(vec3(&data[3..]), vec3(&data[6..])));
                    let projected = length(add(delta, dir, -dot(&dir, &delta)));
                    let value = projected * 1000.;
                    if !value.is_finite() {
                        return None;
                    }
                    let offset = 4 * rules + span_values + i;
                    if step == 0 || value < out[offset] {
                        out[offset] = value;
                        out[4 * r + 1] = time;
                    }
                    (rule[3] - value).max(0.) * 0.001
                }
                // Signed displacement from the root-tip line toward a
                // world pole. A straight assembly has zero displacement.
                10 => {
                    let i = integer(rule[2])?;
                    if i >= bends || rule[3] < 0. {
                        return None;
                    }
                    let data = &p[3 * targets + 6 * spans + 9 * views + 5 * i..];
                    let a = idx(data[0])?;
                    let b = idx(data[1])?;
                    if a == b || a == id || b == id {
                        return None;
                    }
                    let value = 1000.
                        * bend_offset(
                            world[a].center(&nodes[a - 1]),
                            f.center(n),
                            world[b].center(&nodes[b - 1]),
                            vec3(&data[2..]),
                        )?;
                    let offset = 4 * rules + span_values + views + i;
                    if step == 0 || value < out[offset] {
                        out[offset] = value;
                        out[4 * r + 1] = time;
                    }
                    (rule[3] - value).max(0.) * 0.001
                }
                _ => return None,
            } * 1000.;
            if !err.is_finite() {
                return None;
            }
            let row = &mut out[4 * r..][..4];
            if err > row[0] {
                row[0] = err;
                row[1] = time;
            }
            if err > h[3] {
                if row[2] == 0. {
                    row[3] = time;
                }
                row[2] += 1.;
            }
        }
    }
    Some(out)
}
pub fn run(p: &mut [f64]) -> i32 {
    playback(p, false)
}
pub fn run_xyz(p: &mut [f64]) -> i32 {
    playback(p, true)
}
fn playback(p: &mut [f64], xyz: bool) -> i32 {
    let Some(out) = measure(p, xyz) else {
        return -1;
    };
    if out.is_empty() {
        return -2;
    }
    p[..out.len()].copy_from_slice(&out);
    0
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn excursion_versions_share_thresholds_and_keep_world_axis_order() {
        let mut packet = vec![1., 3., 1., 0., 0., 0.5, 1.];
        packet.extend([0.; 7]); // point at root
        packet.extend([3., 0., 0., 0.5, 1., 0., 0., 0., -2., 3., 1., 2., 0., -4.]);
        packet.extend([1., 0., 0., 0., 0., 0., 1.]); // identity rotation
        packet.extend([1., 0., 0., 1., 1., 1.]); // unit scale
        packet.extend([8., 1., 0., 2.]);
        packet.extend([1., 0., 0., 0., 0., 4900.]); // Y travels 5000 mm
        let mut legacy = packet.clone();
        assert_eq!(run(&mut legacy), 0);
        assert_eq!(run_xyz(&mut packet), 0);
        assert_eq!(legacy[..4], packet[..4]);
        assert_eq!(legacy[4], 5000.);
        assert_eq!(packet[0], 100.);
        assert_eq!(&packet[4..7], &[4000., 5000., 3000.]);
    }
    #[test]
    fn signed_bend_handles_unequal_links_and_ambiguous_poles() {
        let start = [1., 2., 3.];
        let end = [1., 2., 9.];
        let pole = [0., -1., 1.];
        assert_eq!(bend_offset(start, [1., 2., 4.], end, pole), Some(0.));
        assert_eq!(bend_offset(start, [1., -1., 4.], end, pole), Some(3.));
        assert_eq!(bend_offset(end, [1., 5., 4.], start, pole), Some(-3.));
        assert_eq!(bend_offset(start, start, end, [0., 0., 1.]), None);
        assert_eq!(bend_offset(start, start, start, pole), None);
    }
    #[test]
    fn arc_and_step() {
        let mut t = Track {
            times: &[0., 1.],
            values: &[0., 0., 0., 1., 0., 0., -0.6, -0.8],
            step: false,
        };
        let v = rotate(normalize(t.sample(0.5)), [1., 0., 0.]);
        assert!(length(sub(v, [0.8, 0.6, 0.])) < 1e-12);
        t.step = true;
        assert_eq!(t.sample::<4>(0.5), [0., 0., 0., 1.]);
        assert_eq!(run(&mut [1., 2., 1., 1., 0., 1.]), -1);
    }
}
