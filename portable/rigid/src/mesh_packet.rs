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
