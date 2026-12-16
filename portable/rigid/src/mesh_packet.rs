//! Shared indexed triangles followed by instances with affine matrices.
use crate::geometry::V;
mod kinematics;
pub fn integer(x: f64) -> Option<usize> {
    (x >= 0. && x <= u32::MAX as f64 && x.fract() == 0.).then_some(x as usize)
}
pub fn take<'a>(p: &mut &'a [f64], n: usize) -> Option<&'a [f64]> {
    let (first, rest) = p.split_at_checked(n)?;
    *p = rest;
    Some(first)
}

type Mesh<'a> = (&'a [f64], &'a [f64]);
pub fn meshes<'a>(input: &mut &'a [f64], mesh_count: usize) -> Option<Vec<Mesh<'a>>> {
    let mut meshes = Vec::new();
    for _ in 0..mesh_count {
        let sizes = take(input, 2)?;
        let xyz = take(input, integer(sizes[0])?)?;
        let indices = take(input, integer(sizes[1])?)?;
        if xyz.len() % 3 != 0 || indices.len() % 3 != 0 || xyz.iter().any(|v| !v.is_finite()) {
            return None;
        }
        for &v in indices {
            if integer(v)? >= xyz.len() / 3 {
                return None;
            }
        }
        meshes.push((xyz, indices));
    }
    Some(meshes)
}

pub fn transform(m: &[f64], p: &[f64]) -> V {
    std::array::from_fn(|i| m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i])
}

pub(crate) fn blend(
    base: &[f64],
    deltas: &[f64],
    active: &[(usize, f64)],
    count: usize,
    vertex: usize,
) -> V {
    let mut point = crate::geometry::vec3(base);
    for &(k, w) in active {
        let start = (k * count + vertex) * 3;
        point = crate::geometry::add(point, crate::geometry::vec3(&deltas[start..]), w);
    }
    point
}

// Materialize local positions for subsequent geometric queries. Packet layout:
// counts (vertices, frames, targets), base positions, sample times, target
// deltas, weight track, and a reserved xyz output block for every pose.
pub fn morph(packet: &mut [f64]) -> i32 {
    if sample_morph(packet).is_some() {
        0
    } else {
        -1
    }
}
fn sample_morph(packet: &mut [f64]) -> Option<()> {
    let h = packet.get(..3)?;
    let count = integer(h[0])?;
    let steps = integer(h[1])?;
    let targets = integer(h[2])?;
    if count == 0
        || !(1..=600).contains(&steps)
        || !(1..=128).contains(&targets)
        || count.checked_mul(steps)? > 2_000_000
        || count.checked_mul(targets)? > 2_000_000
    {
        return None;
    }
    let offset = packet.len().checked_sub(count * steps * 3)?;
    let (input, out) = packet.split_at_mut(offset);
    if !input.iter().all(|v| v.is_finite()) {
        return None;
    }
    let mut p = input.get(3..)?;
    let base = take(&mut p, count * 3)?;
    let times = take(&mut p, steps)?;
    let deltas = take(&mut p, count * targets * 3)?;
    let track = Track::channels(&mut p, targets)?;
    if !p.is_empty() || times[0] < 0. || times.windows(2).any(|w| w[0] >= w[1]) {
        return None;
    }
    let mut active = Vec::new();
    let mut budget = 128_000_000usize;
    for (&t, row) in times.iter().zip(out.chunks_exact_mut(count * 3)) {
        track.weights(t, &mut active);
        budget = budget.checked_sub(active.len() * count)?;
        for (i, (b, v)) in base
            .chunks_exact(3)
            .zip(row.chunks_exact_mut(3))
            .enumerate()
        {
            let point = blend(b, deltas, &active, count, i);
            if !point.iter().all(|v| v.is_finite()) {
                return None;
            }
            v.copy_from_slice(&point);
        }
    }
    Some(())
}

// Contact windows are sorted by vertex. The source position at the
// opening sample is the default anchor for both clips.
struct Pin {
    vertex: usize,
    first: usize,
    last: usize,
    anchor: Option<V>,
    peaks: [[f64; 7]; 2],
}

impl Pin {
    fn observe(&mut self, step: usize, source: V, delivered: V) -> Option<()> {
        if !(self.first..=self.last).contains(&step) {
            return Some(());
        }
        let anchor = *self.anchor.get_or_insert(source);
        for (peak, point) in self.peaks.iter_mut().zip([source, delivered]) {
            let [x, y, z] = crate::geometry::sub(point, anchor);
            let lateral = x * x + y * y;
            let squared = lateral + z * z;
            if !squared.is_finite() {
                return None;
            }
            if squared > peak[0] || step == self.first {
                peak[0] = squared;
                peak[1] = step as f64;
            }
            peak[2] = peak[2].max(lateral);
            if step == self.first || z > peak[3] {
                peak[5] = step as f64;
            }
            if step == self.first || -z > peak[4] {
                peak[6] = step as f64;
            }
            peak[3] = peak[3].max(z);
            peak[4] = peak[4].max(-z);
        }
        Some(())
    }
}

// Compare an instance across two clips. Local points correspond by
// vertex index. Each pose contains the source and delivery world matrices.
// [vertex count, steps, tolerance, source xyz, delivered xyz, poses...]
// Output: peak mm, worst step, worst vertex, failing poses, first failure.
pub fn trajectory(packet: &mut [f64]) -> i32 {
    trajectory_packet(packet, 1)
}
pub fn trajectory_timed(packet: &mut [f64]) -> i32 {
    trajectory_packet(packet, 2)
}
// v3 inserts duration, uniform sample count and pose indices after the
// header and appends six (magnitude, step, vertex) triples to the output.
pub fn trajectory_rates(packet: &mut [f64]) -> i32 {
    trajectory_packet(packet, 3)
}
// v4 uses the same layout, with a final left-limit grid point and an
// extra endpoint pose. Append position and velocity seam measurements.
pub fn trajectory_loop(packet: &mut [f64]) -> i32 {
    trajectory_packet(packet, 4)
}
fn trajectory_packet(packet: &mut [f64], version: u8) -> i32 {
    let Some(result) = trajectory_error(packet, version) else {
        return -1;
    };
    packet[..result.len()].copy_from_slice(&result);
    0
}

fn trajectory_error(mut p: &[f64], version: u8) -> Option<Vec<f64>> {
    let h = take(&mut p, 3)?;
    let count = integer(h[0])?;
    let steps = integer(h[1])?;
    if count == 0
        || steps < 2
        || count.checked_mul(steps)? > 64_000_000
        || h[2] < 0.
        || !h[2].is_finite()
    {
        return None;
    }
    let timed = version >= 2;
    let mut rates = if version >= 3 {
        Some(kinematics::Rates::read(&mut p, count, steps, version == 4)?)
    } else {
        None
    };
    let source = take(&mut p, count * 3)?;
    let delivered = take(&mut p, count * 3)?;
    let matrices = take(&mut p, steps * 32)?;
    if !matrices.iter().chain(p.iter()).all(|x| x.is_finite()) {
        return None;
    }
    // Optional suffix: source varies, target count, remaining source poses,
    // then (if morphing) sample times, position deltas, and weight track.
    let mut poses = &[][..];
    let mut morph = None;
    if !p.is_empty() {
        let flags = take(&mut p, 2)?;
        let targets = integer(flags[1])?;
        if integer(flags[0])? > 1 || targets > 128 {
            return None;
        }
        if flags[0] == 1. {
            poses = take(&mut p, (steps - 1) * count * 3)?;
        }
        if targets > 0 {
            let times = take(&mut p, steps)?;
            if times[0] < 0. || times.windows(2).any(|w| w[0] >= w[1]) {
                return None;
            }
            let deltas = take(&mut p, targets.checked_mul(count * 3)?)?;
            let track = Track::channels(&mut p, targets)?;
            morph = Some((times, deltas, track));
        }
    }
    // Optional contact records padded to hold both output measurements.
    // vertex, first, last, explicit anchor flag, xyz, three reserved zeros.
    // v2 adds a rise and drop step for each of source and delivery.
    let width = if timed { 14 } else { 10 };
    if p.len() % width != 0 || p.len() > 256 * width {
        return None;
    }
    let mut pins = Vec::<Pin>::new();
    for row in p.chunks_exact(width) {
        let vertex = integer(row[0])?;
        let first = integer(row[1])?;
        let last = integer(row[2])?;
        if vertex >= count
            || first >= last
            || last >= steps
            || integer(row[3])? > 1
            || pins.last().is_some_and(|pin| pin.vertex > vertex)
            || row[7..].iter().any(|x| *x != 0.)
        {
            return None;
        }
        pins.push(Pin {
            vertex,
            first,
            last,
            anchor: (row[3] == 1.).then(|| crate::geometry::vec3(&row[4..])),
            peaks: [[0.; 7]; 2],
        });
    }
    let mut active = Vec::new();
    let mut remaining = 128_000_000usize;
    let mut result = [0.; 5];
    for (step, pair) in matrices.chunks_exact(32).enumerate() {
        let source = if step == 0 || poses.is_empty() {
            source
        } else {
            take(&mut poses, count * 3)?
        };
        if let Some((times, _, track)) = &morph {
            track.weights(times[step], &mut active);
            remaining = remaining.checked_sub(active.len().checked_mul(count)?)?;
        }
        let mut observe = rates.as_mut();
        if observe.as_mut().is_some_and(|r| !r.begin(step)) {
            observe = None;
        }
        let mut cursor = 0;
        let mut peak = 0.;
        for (vertex, (a, b)) in source
            .chunks_exact(3)
            .zip(delivered.chunks_exact(3))
            .enumerate()
        {
            let a = transform(pair, a);
            let b = if let Some((_, deltas, _)) = &morph {
                let point = blend(b, deltas, &active, count, vertex);
                transform(&pair[16..], &point)
            } else {
                transform(&pair[16..], b)
            };
            if let Some(r) = observe.as_mut() {
                r.observe(vertex, [a, b])?;
            }
            while cursor < pins.len() && pins[cursor].vertex == vertex {
                pins[cursor].observe(step, a, b)?;
                cursor += 1;
            }
            let squared = (a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2);
            if !squared.is_finite() {
                return None;
            }
            if squared > peak {
                peak = squared;
                if peak > result[0] {
                    result[0] = peak;
                    result[1] = step as f64;
                    result[2] = vertex as f64;
                }
            }
        }
        if peak.sqrt() > h[2] {
            if result[3] == 0. {
                result[4] = step as f64;
            }
            result[3] += 1.;
        }
    }
    result[0] = result[0].sqrt();
    let mut output = result.to_vec();
    for pin in pins {
        for [squared, step, lateral, above, below, rise_step, drop_step] in pin.peaks {
            output.extend([squared.sqrt(), step, lateral.sqrt(), above, below]);
            if timed {
                output.extend([rise_step, drop_step]);
            }
        }
    }
    if let Some(r) = rates {
        r.append(&mut output)
    }
    Some(output)
}

// A zero reference length captures one [coordinate count, world xyz...] record
// per instance. Otherwise compare matching vertices and return the peak drift.
fn compare(mut input: &[f64]) -> Option<Vec<f64>> {
    let header = take(&mut input, 3)?;
    let count = integer(header[2])?;
    let mut reference = take(&mut input, integer(header[0])?)?;
    let capture = reference.is_empty();
    let meshes = meshes(&mut input, integer(header[1])?)?;
    let mut result = Vec::new();
    let mut peak = 0f64;
    let mut total = 0usize;
    if count == 0 || count > 2048 {
        return None;
    }
    for _ in 0..count {
        let obj = take(&mut input, 18)?;
        let (xyz, _) = meshes.get(integer(obj[0])?)?;
        total = total.checked_add(xyz.len())?;
        if xyz.is_empty() || total > 6_000_000 {
            return None;
        }
        if capture {
            result.push(xyz.len() as f64);
        } else if integer(take(&mut reference, 1)?[0])? != xyz.len() {
            return None;
        }
        for point in xyz.chunks_exact(3) {
            let v = transform(&obj[2..], point);
            if !v.iter().all(|x| x.is_finite()) {
                return None;
            }
            if capture {
                result.extend(v);
            } else {
                let r = take(&mut reference, 3)?;
                let d = (v[0] - r[0]).hypot(v[1] - r[1]).hypot(v[2] - r[2]);
                if !d.is_finite() {
                    return None;
                }
                peak = peak.max(d);
            }
        }
    }
    if !reference.is_empty() {
        return None;
    }
    if !capture {
        result.push(peak);
    }
    Some(result)
}

pub fn drift(p: &mut [f64]) -> i32 {
    let Some(out) = compare(p) else { return -1 };
    if out.len() > p.len() {
        return -1;
    }
    p[..out.len()].copy_from_slice(&out);
    0
}

// Extremal points of an affine triangle lie at its vertices. Ignore any
// unreferenced points kept by the author in the source asset.
fn bounds(mut input: &[f64]) -> Option<Vec<[f64; 8]>> {
    let header = take(&mut input, 2)?;
    let count = integer(header[1])?;
    if count > input.len() / 18 {
        return None;
    }
    let meshes = meshes(&mut input, integer(header[0])?)?;
    let mut result = Vec::with_capacity(count);
    let mut visited = Vec::new();
    for _ in 0..count {
        let obj = take(&mut input, 18)?;
        let (xyz, indices) = meshes.get(integer(obj[0])?)?;
        if indices.is_empty() {
            return None;
        }
        let mut min = [f64::INFINITY; 3];
        let mut max = [f64::NEG_INFINITY; 3];
        let mut witness = [0.; 2];
        visited.clear();
        visited.resize(xyz.len() / 3, false);
        for &index in *indices {
            let index = index as usize;
            if visited[index] {
                continue;
            }
            visited[index] = true;
            let point = transform(&obj[2..], &xyz[3 * index..]);
            if !point.iter().all(|x| x.is_finite()) {
                return None;
            }
            if point[2] < min[2] {
                witness = [point[0], point[1]]
            }
            for k in 0..3 {
                min[k] = min[k].min(point[k]);
                max[k] = max[k].max(point[k]);
            }
        }
        result.push([
            min[0], min[1], min[2], max[0], max[1], max[2], witness[0], witness[1],
        ]);
    }
    Some(result)
}

pub fn extents(p: &mut [f64]) -> i32 {
    let Some(rows) = bounds(p) else {
        return -1;
    };
    for (dst, row) in p.chunks_exact_mut(8).zip(rows) {
        dst.copy_from_slice(&row)
    }
    0
}
pub(crate) struct Track<'a> {
    pub(crate) times: &'a [f64],
    pub(crate) values: &'a [f64],
    pub(crate) step: bool,
}
impl<'a> Track<'a> {
    pub(crate) fn channels(p: &mut &'a [f64], width: usize) -> Option<Self> {
        let h = take(p, 2)?;
        let n = integer(h[0])?;
        if n == 0 || n > 100000 || integer(h[1])? > 1 {
            return None;
        }
        let times = take(p, n)?;
        if times[0] < 0. || times.windows(2).any(|w| w[0] >= w[1]) {
            return None;
        }
        let values = take(p, n * width)?;
        Some(Self {
            times,
            values,
            step: h[1] != 0.,
        })
    }
    pub(crate) fn interval(&self, time: f64) -> (usize, usize, f64) {
        let j = self.times.partition_point(|&t| t <= time);
        let i = j.saturating_sub(1);
        if j == 0 || j == self.times.len() || self.step {
            return (i, i, 0.);
        }
        (
            i,
            j,
            (time - self.times[i]) / (self.times[j] - self.times[i]),
        )
    }
    // Weights are scalar channels, even when there are four targets.
    pub(crate) fn weights(&self, time: f64, out: &mut Vec<(usize, f64)>) {
        let (i, j, t) = self.interval(time);
        let width = self.values.len() / self.times.len();
        out.clear();
        for k in 0..width {
            let w = self.values[i * width + k] * (1. - t) + self.values[j * width + k] * t;
            if w != 0. {
                out.push((k, w));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn morph_weights_are_independent_scalars() {
        let mut p = vec![1., 3., 0., 0., 0., 0., 0., 0., 0.];
        for _ in 0..6 {
            p.extend([
                1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
            ]);
        }
        p.extend([1., 4., 1., 0., 0., 2., 0., 0.]); // source poses after time zero
        p.extend([0., 0.5, 1.]);
        for x in 1..=4 {
            p.extend([x as f64, 0., 0.]);
        }
        let flag = p.len() + 1;
        p.extend([2., 0., 0., 1., 0., 0., 0., 0., 0., 0., 0., 0.5]);
        assert_eq!(trajectory_error(&p, 1), Some(vec![0.; 5]));
        p[flag] = 1.;
        assert_eq!(trajectory_error(&p, 1), Some(vec![1., 1., 0., 1., 1.]));
        p.pop();
        assert_eq!(trajectory_error(&p, 1), None);
    }
    #[test]
    fn morph_stream_reconstructs_poses_and_validates_sizes() {
        let mut p = vec![
            1., 3., 1., 1., 2., 3., 0., 0.5, 1., 4., 0., -2., 2., 0., 0., 1., 0., 1.,
        ];
        let start = p.len();
        p.resize(start + 9, 0.);
        assert_eq!(morph(&mut p), 0);
        assert_eq!(&p[start..], &[1., 2., 3., 3., 2., 2., 5., 2., 1.]);
        p[13] = 1.;
        assert_eq!(morph(&mut p), 0);
        assert_eq!(&p[start + 3..start + 6], &[1., 2., 3.]);
        p.pop();
        assert_eq!(morph(&mut p), -1);
    }
    #[test]
    fn pin_windows_measure_horizontal_and_signed_vertical_extrema() {
        let mut pin = Pin {
            vertex: 0,
            first: 1,
            last: 2,
            anchor: Some([1., 2., 3.]),
            peaks: [[0.; 7]; 2],
        };
        pin.observe(0, [100.; 3], [100.; 3]).unwrap();
        pin.observe(1, [1., 2., 3.], [4., 6., -9.]).unwrap();
        pin.observe(2, [1., 2., 3.], [1., 2., 5.]).unwrap();
        assert_eq!(
            pin.peaks,
            [
                [0., 1., 0., 0., 0., 1., 1.],
                [169., 1., 25., 2., 12., 2., 1.]
            ]
        );
    }
    #[test]
    fn trajectory_matches_vertex_and_step() {
        let mut p = vec![2., 2., 0.1, 0., 0., 0., 1., 0., 0., 0., 0., 0., 1., 0., 0.];
        let m = [
            1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
        ];
        for _ in 0..4 {
            p.extend(m);
        }
        p[15 + 3 * 16] = 4.;
        let mut truncated = p[..p.len() - 1].to_vec();
        assert_eq!(trajectory(&mut truncated), -1);
        assert_eq!(trajectory_timed(&mut p.clone()), 0);
        assert_eq!(trajectory(&mut p), 0);
        assert_eq!(&p[..5], &[3., 1., 1., 1., 1.]);
    }
    #[test]
    fn compares_world_positions_and_rejects_truncated_reference() {
        let mesh = [
            3., 0., 2., 3., 4., 0., 1., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 10., 20.,
            30., 1.,
        ];
        let mut packet = vec![0., 1., 1.];
        packet.extend(mesh);
        assert_eq!(drift(&mut packet), 0);
        assert_eq!(&packet[..4], &[3., 12., 23., 34.]);
        let mut shifted = vec![4., 1., 1.];
        shifted.extend_from_slice(&packet[..4]);
        shifted.extend(mesh);
        shifted[4] += 3.;
        shifted[6] -= 4.;
        let mut broken = shifted.clone();
        broken[0] = 3.;
        assert_eq!(drift(&mut broken), -1);
        assert_eq!(drift(&mut shifted), 0);
        assert_eq!(shifted[0], 5.);
    }

    #[test]
    fn indexed_bounds_exclude_unused_vertices_and_include_transform() {
        let mut p = [
            1., 1., 12., 3., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0., -999., 0., 1., 2., 0., 1.,
            0., 0., -2., 0., 0., 3., 0., 0., 1., 0., 0., 0., 5., 6., 7., 1.,
        ];
        let mut invalid = p;
        invalid[16] = 4.;
        assert_eq!(extents(&mut invalid), -1);
        assert_eq!(extents(&mut p), 0);
        assert_eq!(p[..8], [5., 6., 5., 5., 9., 7., 5., 6.]);
    }
}
