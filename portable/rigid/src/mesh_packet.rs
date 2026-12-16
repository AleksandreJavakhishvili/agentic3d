//! Shared indexed triangles followed by instances with affine matrices.
use crate::geometry::V;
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

// Compare a rigid instance across two clips. Local points correspond by
// vertex index. Each pose contains the source and delivery world matrices.
// [vertex count, steps, tolerance, source xyz, delivered xyz, poses...]
// Output: peak mm, worst step, worst vertex, failing poses, first failure.
pub fn trajectory(packet: &mut [f64]) -> i32 {
    let Some(result) = trajectory_error(packet) else {
        return -1;
    };
    packet[..5].copy_from_slice(&result);
    0
}

fn trajectory_error(mut p: &[f64]) -> Option<[f64; 5]> {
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
    let source = take(&mut p, count * 3)?;
    let delivered = take(&mut p, count * 3)?;
    if p.len() != steps * 32 || !p.iter().all(|x| x.is_finite()) {
        return None;
    }
    let mut result = [0.; 5];
    for (step, pair) in p.chunks_exact(32).enumerate() {
        let mut peak = 0.;
        for (vertex, (a, b)) in source
            .chunks_exact(3)
            .zip(delivered.chunks_exact(3))
            .enumerate()
        {
            let a = transform(pair, a);
            let b = transform(&pair[16..], b);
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
    Some(result)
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
#[cfg(test)]
mod tests {
    use super::*;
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
