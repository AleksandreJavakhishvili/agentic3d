//! Orthographic object visibility at pixel centers, with an optional backdrop
//! heuristic. Geometry is shared across instances. All indices are zero based.
use crate::geometry::V;

use crate::mesh_packet::{integer, meshes, take, transform};
struct Image {
    w: usize,
    h: usize,
    depth: Vec<f64>,
    owner: Vec<u32>,
    coverage: Vec<bool>,
}
impl Image {
    fn draw(&mut self, id: u32, selected: bool, a: V, b: V, c: V) {
        if a[2].min(b[2]).min(c[2]) > -0.001 {
            return;
        }
        let (ax, ay, bx, by) = (b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]);
        let det = ax * by - ay * bx;
        if det == 0. {
            return;
        }
        let bounds = |i: usize, limit: usize| {
            let lo = (a[i].min(b[i]).min(c[i]) - 0.5).ceil() as usize;
            let hi = (a[i].max(b[i]).max(c[i]) + 0.5).floor() as usize;
            lo..hi.min(limit)
        };
        for y in bounds(1, self.h) {
            for x in bounds(0, self.w) {
                let dx = x as f64 + 0.5 - a[0];
                let dy = y as f64 + 0.5 - a[1];
                let u = (dx * by - dy * bx) / det;
                let v = (dy * ax - dx * ay) / det;
                if u < 0. || v < 0. || u + v > 1. {
                    continue;
                }
                let z = a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]);
                let i = y * self.w + x;
                if selected && z <= -0.001 {
                    self.coverage[i] = true;
                }
                if z <= -0.001 && z > self.depth[i] {
                    self.depth[i] = z;
                    self.owner[i] = id;
                }
            }
        }
    }
    fn backdrop(&self, count: usize) -> u32 {
        let mut visible = vec![0usize; count + 1];
        let mut border = vec![0usize; count + 1];
        for (i, &id) in self.owner.iter().enumerate() {
            visible[id as usize] += 1;
            let x = i % self.w;
            if x == 0 || x + 1 == self.w || i < self.w || i >= self.owner.len() - self.w {
                border[id as usize] += 1;
            }
        }
        let total = self.owner.len();
        let perimeter = border.iter().sum::<usize>();
        // Require a second visible subject. An empty background or a single
        // close-up must not cause the entire selection to disappear.
        for id in 1..=count {
            if visible[id] > total / 2
                && 4 * border[id] >= 3 * perimeter
                && total - visible[id] - visible[0] >= total.div_ceil(100)
            {
                return id as u32;
            }
        }
        0
    }
}

// Header: width, height, px/mm, auto flag, mesh count, object count,
// half-open crop x0 y0 x1 y1. Mesh records: xyz count, index count, xyz,
// indices. Object records: mesh, include flag, column-major view matrix.
// Output: excluded object ordinal (1 based, zero for none), then byte mask in row order.
enum Output {
    Mask(u32, Vec<u8>),
    // Slot zero counts visible pixels. Other slots count pixels hidden
    // by each nearest non-selected object, indexed by scene ordinal.
    Coverage(Vec<u32>, bool),
}
fn raster(mut input: &[f64]) -> Option<Output> {
    let header = take(&mut input, 10)?;
    let w = integer(header[0])?;
    let h = integer(header[1])?;
    let scale = header[2];
    let auto = header[3] == 1.;
    let measure = header[3] == 2.;
    let mut clipped = false;
    let mesh_count = integer(header[4])?;
    let count = integer(header[5])?;
    let [x0, y0, x1, y1] = [
        integer(header[6])?,
        integer(header[7])?,
        integer(header[8])?,
        integer(header[9])?,
    ];
    let pixels = w.checked_mul(h)?;
    if pixels == 0
        || pixels > 4096 * 4096
        || !scale.is_finite()
        || scale <= 0.
        || count > input.len() / 18
        || mesh_count > input.len() / 2
        || x0 > x1
        || y0 > y1
        || x1 > w
        || y1 > h
    {
        return None;
    }
    let meshes = meshes(&mut input, mesh_count)?;
    let mut image = Image {
        w,
        h,
        depth: vec![f64::NEG_INFINITY; pixels],
        owner: vec![0; pixels],
        coverage: if measure {
            vec![false; pixels]
        } else {
            Vec::new()
        },
    };
    let mut include = vec![false];
    let mut points = Vec::<V>::new();
    for id in 1..=count {
        let object = take(&mut input, 18)?;
        let (xyz, indices) = meshes.get(integer(object[0])?)?;
        include.push(object[1] == 1.);
        let m = &object[2..];
        if m.iter().any(|v| !v.is_finite()) {
            return None;
        }
        points.clear();
        for p in xyz.chunks_exact(3) {
            let [x, y, z] = transform(m, p);
            points.push([w as f64 / 2. + x * scale, h as f64 / 2. - y * scale, z]);
        }
        let selected = measure && include[id];
        if selected && !clipped {
            clipped = indices.iter().any(|&index| {
                let [x, y, z] = points[index as usize];
                x < 0. || x > w as f64 || y < 0. || y > h as f64 || z > -0.001
            });
        }
        for tri in indices.chunks_exact(3) {
            image.draw(
                id as u32,
                selected,
                points[tri[0] as usize],
                points[tri[1] as usize],
                points[tri[2] as usize],
            );
        }
    }
    if measure {
        let mut counts = vec![0; count + 1];
        for (covered, owner) in image.coverage.into_iter().zip(image.owner) {
            if covered {
                let id = owner as usize;
                counts[if include[id] { 0 } else { id }] += 1;
            }
        }
        return Some(Output::Coverage(counts, clipped));
    }
    let excluded = if auto { image.backdrop(count) } else { 0 };
    let mut words = vec![0u8; pixels];
    for y in y0..y1 {
        for x in x0..x1 {
            let i = y * w + x;
            let id = image.owner[i];
            if include[id as usize] && id != excluded {
                words[i] = 1;
            }
        }
    }
    Some(Output::Mask(excluded, words))
}

pub fn run(p: &mut [f64]) -> i32 {
    let (excluded, words) = match raster(p) {
        None => return -1,
        Some(Output::Mask(id, mask)) => (id, mask),
        Some(Output::Coverage(counts, clipped)) => {
            p[0] = -2.;
            p[1] = f64::from(clipped);
            for (dst, n) in p[2..].iter_mut().zip(counts) {
                *dst = n as f64;
            }
            return 0;
        }
    };
    if p.len() <= words.len().div_ceil(8) {
        return -1;
    }
    p[0] = excluded as f64;
    for (dst, chunk) in p[1..].iter_mut().zip(words.chunks(8)) {
        let mut bytes = [0u8; 8];
        bytes[..chunk.len()].copy_from_slice(chunk);
        *dst = f64::from_ne_bytes(bytes);
    }
    0
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_invalid_buffers() {
        assert_eq!(run(&mut []), -1);
        let mut p = [
            2., 2., 1., 0., 1., 0., 0., 0., 2., 2., 3., 3., 0., 0., 0., 0., 0., 1.,
        ];
        assert_eq!(run(&mut p), -1);
        p[17] = 0.5;
        assert_eq!(run(&mut p), -1);
        p[17] = 0.;
        assert_eq!(run(&mut p), 0);
    }
}
