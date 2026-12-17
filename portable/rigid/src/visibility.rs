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
    fn new(w: usize, h: usize, pixels: usize, measure: bool) -> Self {
        Self {
            w,
            h,
            depth: vec![f64::NEG_INFINITY; pixels],
            owner: vec![0; pixels],
            coverage: if measure {
                vec![false; pixels]
            } else {
                Vec::new()
            },
        }
    }

    fn project(&self, points: &mut Vec<V>, scale: f64, vertices: impl Iterator<Item = V>) {
        points.clear();
        points.extend(vertices.map(|[x, y, z]| {
            [
                self.w as f64 / 2. + x * scale,
                self.h as f64 / 2. - y * scale,
                z,
            ]
        }));
    }

    fn triangles<T: Copy + Into<f64>>(
        &mut self,
        id: u32,
        selected: bool,
        points: &[V],
        indices: &[T],
    ) -> Option<()> {
        for tri in indices.chunks_exact(3) {
            let point = |i: T| points.get(i.into() as usize).copied();
            self.draw(id, selected, point(tri[0])?, point(tri[1])?, point(tri[2])?);
        }
        Some(())
    }

    fn mask(&self, include: &[bool], auto: bool, [x0, y0, x1, y1]: [usize; 4]) -> (u32, Vec<u8>) {
        let excluded = if auto {
            self.backdrop(include.len() - 1)
        } else {
            0
        };
        let mut words = vec![0u8; self.owner.len()];
        for y in y0..y1 {
            for x in x0..x1 {
                let i = y * self.w + x;
                let id = self.owner[i];
                if include[id as usize] && id != excluded {
                    words[i] = 1;
                }
            }
        }
        (excluded, words)
    }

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

fn pixel_count(w: usize, h: usize, scale: f64, crop: [usize; 4]) -> Option<usize> {
    let pixels = w.checked_mul(h)?;
    let [x0, y0, x1, y1] = crop;
    if pixels == 0
        || pixels > 4096 * 4096
        || !scale.is_finite()
        || scale <= 0.
        || x0 > x1
        || y0 > y1
        || x1 > w
        || y1 > h
    {
        return None;
    }
    Some(pixels)
}

/// Borrowed indexed triangles with a column-major local-to-view transform.
pub struct Instance<'a> {
    pub positions: &'a [[f32; 3]],
    pub indices: &'a [u32],
    pub view: [f64; 16],
    pub include: bool,
}

/// Returns a full-size byte mask and the zero-based index of any auto backdrop.
/// All instances occlude, and backdrop detection precedes the half-open crop.
pub fn mask(
    w: usize,
    h: usize,
    scale: f64,
    crop: [usize; 4],
    auto: bool,
    instances: &[Instance<'_>],
) -> Option<(Vec<u8>, Option<usize>)> {
    let pixels = pixel_count(w, h, scale, crop)?;
    let mut image = Image::new(w, h, pixels, false);
    let mut points = Vec::new();
    let mut include = vec![false];
    for instance in instances {
        if instance.indices.len() % 3 != 0
            || instance.view.iter().any(|v| !v.is_finite())
            || instance.positions.iter().flatten().any(|v| !v.is_finite())
        {
            return None;
        }
        let id = u32::try_from(include.len()).ok()?;
        include.push(instance.include);
        image.project(
            &mut points,
            scale,
            instance
                .positions
                .iter()
                .map(|p| transform(&instance.view, &p.map(f64::from))),
        );
        image.triangles(id, false, &points, instance.indices)?;
    }
    let (excluded, mask) = image.mask(&include, auto, crop);
    Some((mask, (excluded as usize).checked_sub(1)))
}

// Header: width, height, px/mm, auto flag, mesh count, object count,
// half-open crop x0 y0 x1 y1. Mesh records: xyz count, index count, xyz,
// indices. Object records: mesh, include flag, column-major view matrix.
// Output: excluded object ordinal (1 based, zero for none), then byte mask in row order.
enum Output {
    Mask(u32, Vec<u8>),
    // Slot zero counts visible pixels. Other slots count pixels hidden
    // by each nearest non-selected object, indexed by scene ordinal.
    Coverage(Vec<f64>),
}
// Extrema of the two affine rows on a local bounding box, evaluated in
// the same order as transform() to keep touching boundaries conservative.
fn project((lo, hi): &(V, V), m: &[f64]) -> [f64; 4] {
    std::array::from_fn(|i| {
        let row = i % 2;
        let point: V = std::array::from_fn(|k| {
            if (m[4 * k + row] < 0.) != (i >= 2) {
                hi[k]
            } else {
                lo[k]
            }
        });
        transform(m, &point)[row]
    })
}
fn raster(mut input: &[f64]) -> Option<Output> {
    let header = take(&mut input, 10)?;
    let w = integer(header[0])?;
    let h = integer(header[1])?;
    let scale = header[2];
    let auto = header[3] == 1.;
    // Mode 3 shares one mesh table across multiple rigid views. The first
    // scale is in the header, subsequent scales precede each instance table.
    let batch = header[3] == 3.;
    let measure = header[3] == 2. || batch;
    let steps = if batch { integer(header[6])? } else { 1 };
    let mesh_count = integer(header[4])?;
    let count = integer(header[5])?;
    let crop = if batch {
        [0, 0, w, h]
    } else {
        [
            integer(header[6])?,
            integer(header[7])?,
            integer(header[8])?,
            integer(header[9])?,
        ]
    };
    let pixels = pixel_count(w, h, scale, crop)?;
    if steps == 0
        || (batch
            && (count == 0
                || steps > 9600
                || steps.checked_mul(pixels)? > 256_000_000
                || steps.checked_mul(count)? > 128 * 600 * 16))
        || count > input.len() / 18
        || mesh_count > input.len() / 2
    {
        return None;
    }
    let meshes = meshes(&mut input, mesh_count)?;
    let mut image = Image::new(w, h, pixels, measure);
    let boxes = if batch {
        meshes
            .iter()
            .map(|(xyz, _)| {
                let mut lo = [f64::INFINITY; 3];
                let mut hi = [f64::NEG_INFINITY; 3];
                for p in xyz.chunks_exact(3) {
                    for i in 0..3 {
                        lo[i] = lo[i].min(p[i]);
                        hi[i] = hi[i].max(p[i]);
                    }
                }
                (lo, hi)
            })
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    let mut output = Vec::new();
    let mut points = Vec::<V>::new();
    for step in 0..steps {
        let scale = if step == 0 {
            scale
        } else {
            take(&mut input, 1)?[0]
        };
        if !scale.is_finite() || scale <= 0. {
            return None;
        }
        if step > 0 {
            image.owner.fill(0);
            image.depth.fill(f64::NEG_INFINITY);
            image.coverage.fill(false);
        }
        let objects = take(&mut input, 18 * count)?;
        let mut region = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        if batch {
            for obj in objects.chunks_exact(18).filter(|o| o[1] == 1.) {
                let b = project(boxes.get(integer(obj[0])?)?, &obj[2..]);
                for i in 0..2 {
                    region[i] = region[i].min(b[i]);
                    region[i + 2] = region[i + 2].max(b[i + 2]);
                }
            }
        }
        let mut clipped = false;
        let mut include = vec![false];

        for id in 1..=count {
            let object = &objects[(id - 1) * 18..][..18];
            let (xyz, indices) = meshes.get(integer(object[0])?)?;
            include.push(object[1] == 1.);
            let m = &object[2..];
            if m.iter().any(|v| !v.is_finite()) {
                return None;
            }
            // Transform the local box first. Objects separated in the image
            // plane cannot hide any selected pixel, regardless of depth.
            if batch && !include[id] {
                let rect = project(&boxes[integer(object[0])?], m);
                if rect[0] > region[2]
                    || rect[1] > region[3]
                    || rect[2] < region[0]
                    || rect[3] < region[1]
                {
                    continue;
                }
            }
            image.project(
                &mut points,
                scale,
                xyz.chunks_exact(3).map(|p| transform(m, p)),
            );
            let selected = measure && include[id];
            if selected && !clipped {
                clipped = indices.iter().any(|&index| {
                    let [x, y, z] = points[index as usize];
                    x < 0. || x > w as f64 || y < 0. || y > h as f64 || z > -0.001
                });
            }
            image.triangles(id as u32, selected, &points, indices)?;
        }
        if measure {
            let mut counts = vec![0; count + 1];
            for (covered, owner) in image
                .coverage
                .iter()
                .copied()
                .zip(image.owner.iter().copied())
            {
                if covered {
                    let id = owner as usize;
                    counts[if include[id] { 0 } else { id }] += 1;
                }
            }
            output.extend([-2., f64::from(clipped)]);
            output.extend(counts.into_iter().map(f64::from));
            continue;
        }
        let (excluded, words) = image.mask(&include, auto, crop);
        return Some(Output::Mask(excluded, words));
    }
    Some(Output::Coverage(output))
}

pub(crate) fn run(p: &mut [f64]) -> i32 {
    let (excluded, words) = match raster(p) {
        None => return -1,
        Some(Output::Mask(id, mask)) => (id, mask),
        Some(Output::Coverage(values)) => {
            let Some(dst) = p.get_mut(..values.len()) else {
                return -1;
            };
            dst.copy_from_slice(&values);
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
    fn typed_masks_match_packets() {
        let positions = [[-1., -1., 0.], [1., -1., 0.], [1., 1., 0.], [-1., 1., 0.]];
        let indices = [0, 1, 2, 0, 2, 3];
        let square = |size, z, include| Instance {
            positions: &positions,
            indices: &indices,
            include,
            view: [
                size, 0., 0., 0., 0., size, 0., 0., 0., 0., 1., 0., 0., 0., z, 1.,
            ],
        };
        // The crop cuts the central subject in half. The backdrop only
        // qualifies when measured over the full image.
        for (auto, foreground, expected) in [(true, true, 2), (false, false, 6), (false, true, 8)] {
            let instances = [square(4., -2., true), square(1., -1., foreground)];
            let (bytes, excluded) = mask(8, 8, 1., [2, 2, 4, 6], auto, &instances).unwrap();
            assert_eq!(bytes.iter().sum::<u8>(), expected);
            assert_eq!(excluded, auto.then_some(0));
            let mut packet = vec![8., 8., 1., f64::from(auto), 1., 2., 2., 2., 4., 6., 12., 6.];
            packet.extend(positions.into_iter().flatten().map(f64::from));
            packet.extend(indices.map(f64::from));
            for instance in instances {
                packet.extend([0., f64::from(instance.include)]);
                packet.extend(instance.view);
            }
            assert_eq!(run(&mut packet), 0);
            assert_eq!(packet[0], f64::from(auto));
            assert_eq!(
                bytes,
                packet[1..9]
                    .iter()
                    .flat_map(|v| v.to_ne_bytes())
                    .collect::<Vec<_>>()
            );
        }
    }

    #[test]
    fn shared_geometry_matches_independent_rasters() {
        // A moving occluder crosses two independently selected, rotated
        // instances. Zoom, depth order, clipping and reflection all vary.
        let mesh = [9., 3., -2., -1., 0., 2., -1., 0., 0., 2., 0., 0., 1., 2.];
        let views = 64;
        let mut batch = vec![32., 32., 1., 3., 1., 3., views as f64, 0., 0., 0.];
        batch.extend(mesh);
        let mut expected = Vec::new();
        for i in 0..views {
            let angle = i as f64 * 0.153;
            let (s, c) = angle.sin_cos();
            let zoom = 1. + 0.12 * i as f64;
            let mut frame = vec![32., 32., zoom, 2., 1., 3., 0., 0., 32., 32.];
            frame.extend(mesh);
            if i > 0 {
                batch.push(zoom);
            }
            for (selected, x, z, flip) in [
                (0., c * 6., s * 3. - 3., -1.),
                (1., -2., -3., 1.),
                (1., 2., -4., -1.),
            ] {
                let instance = [
                    0.,
                    selected,
                    c * flip,
                    s * flip,
                    0.,
                    0.,
                    -s,
                    c,
                    0.,
                    0.,
                    0.,
                    0.,
                    1.,
                    0.,
                    x,
                    0.,
                    z,
                    1.,
                ];
                frame.extend(instance);
                batch.extend(instance);
            }
            assert_eq!(run(&mut frame), 0);
            expected.extend_from_slice(&frame[..6]);
        }
        assert!(expected.chunks_exact(6).any(|r| r[3] > 0.));
        assert!(expected.chunks_exact(6).any(|r| r[3] == 0.));
        let truncated = batch.len() - 1;
        assert_eq!(run(&mut batch[..truncated]), -1);
        assert_eq!(run(&mut batch), 0);
        assert_eq!(&batch[..expected.len()], &expected);
    }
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
