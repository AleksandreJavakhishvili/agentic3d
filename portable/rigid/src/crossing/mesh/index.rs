//! Persistent local-space triangle index. Generic meshes use a balanced BVH.
//! Heightfields use their grid directly, including perimeter walls and base.
use super::{Face, V};
use crate::geometry::{add, length, scale, sub, vec3};

pub(super) struct Index<'a> {
    pub positions: &'a [f64],
    pub indices: &'a [f64],
    pub rows: usize,
    pub cols: usize,
}
impl Index<'_> {
    fn face(&self, id: usize) -> Option<Face> {
        let indices = self.indices.get(id.checked_mul(3)?..)?.get(..3)?;
        let vertex = |i: usize| {
            let at = (indices[i] as usize).checked_mul(3)?;
            Some(vec3(self.positions.get(at..)?.get(..3)?))
        };
        Some(Face([vertex(0)?, vertex(1)?, vertex(2)?]))
    }
    pub fn init(&self, tree: &mut [f64]) -> Option<usize> {
        let count = self.indices.len() / 3;
        if !self.positions.iter().all(|x| x.is_finite())
            || !self
                .indices
                .iter()
                .all(|&i| i >= 0. && i.fract() == 0. && i < (self.positions.len() / 3) as f64)
        {
            return None;
        }
        if self.rows > 0 {
            return Some(count);
        }
        let mut faces = Vec::with_capacity(count);
        for id in 0..count {
            let face = self.face(id)?;
            if length(face.cross()) == 0. {
                continue;
            }
            let [a, b, c] = face.0;
            faces.push((id, scale(add(add(a, b, 1.), c, 1.), 1. / 3.)));
        }
        if faces.is_empty() {
            return None;
        }
        let (order, bounds) = tree.split_at_mut(count);
        self.build(&mut faces, bounds, 0)?;
        for (dst, (id, _)) in order.iter_mut().zip(&faces) {
            *dst = *id as f64
        }
        Some(faces.len())
    }
    fn build(&self, faces: &mut [(usize, V)], bounds: &mut [f64], node: usize) -> Option<()> {
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for &(id, _) in faces.iter() {
            for point in self.face(id)?.0 {
                for i in 0..3 {
                    lo[i] = lo[i].min(point[i]);
                    hi[i] = hi[i].max(point[i])
                }
            }
        }
        let row = bounds.get_mut(node * 6..node * 6 + 6)?;
        row[..3].copy_from_slice(&lo);
        row[3..].copy_from_slice(&hi);
        if faces.len() > 6 {
            let [x, y, z] = sub(hi, lo);
            let axis = if x >= y && x >= z {
                0
            } else if y >= z {
                1
            } else {
                2
            };
            // Stable sort preserves input order on tied faces at every level.
            faces.sort_by(|a, b| {
                a.1[axis]
                    .partial_cmp(&b.1[axis])
                    .unwrap_or(std::cmp::Ordering::Equal)
            });
            let (left, right) = faces.split_at_mut(faces.len() / 2);
            self.build(left, bounds, 2 * node + 1)?;
            self.build(right, bounds, 2 * node + 2)?;
        }
        Some(())
    }
    pub fn visit(
        &self,
        tree: &[f64],
        active: usize,
        p: V,
        reach: f64,
        mut visit: impl FnMut(usize, Face, V) -> bool,
    ) -> Option<()> {
        let mut test = |id: usize| {
            let face = self.face(id)?;
            let closest = face.closest(p);
            Some(
                crate::geometry::norm2(sub(closest, p)) > reach * reach || visit(id, face, closest),
            )
        };
        if self.rows != 0 {
            return self.grid(p, reach, test);
        }
        let (order, bounds) = tree.split_at(self.indices.len() / 3);
        // One pending right child per level. The packet length bounds depth.
        let mut stack = [(0, 0, 0); 32];
        stack[0] = (0, 0, active);
        let mut size = 1;
        while size > 0 {
            size -= 1;
            let (node, lo, hi) = stack[size];
            let b = bounds.get(node * 6..node * 6 + 6)?;
            let closest = std::array::from_fn(|i| p[i].max(b[i]).min(b[i + 3]));
            if length(sub(closest, p)) > reach {
                continue;
            }
            if hi - lo > 6 {
                let mid = (lo + hi) / 2;
                stack[size] = (2 * node + 2, mid, hi);
                stack[size + 1] = (2 * node + 1, lo, mid);
                size += 2;
            } else {
                for &id in &order[lo..hi] {
                    if !test(id as usize)? {
                        return Some(());
                    }
                }
            }
        }
        Some(())
    }
    fn grid(&self, p: V, reach: f64, mut test: impl FnMut(usize) -> Option<bool>) -> Option<()> {
        // Include both cells at a grid line. Samples are stored row-major.
        let range = |axis: usize, stride: usize, count: usize| {
            let cut = |value: f64, inclusive: bool| {
                let (mut lo, mut hi) = (0, count);
                while lo < hi {
                    let mid = (lo + hi) / 2;
                    let v = self.positions[axis + mid * stride];
                    if v < value || (inclusive && v == value) {
                        lo = mid + 1
                    } else {
                        hi = mid
                    }
                }
                lo
            };
            (
                cut(p[axis] - reach, false).saturating_sub(1),
                cut(p[axis] + reach, true).min(count - 1),
            )
        };
        let (x0, x1) = range(0, 3, self.cols);
        let (y0, y1) = range(1, 3 * self.cols, self.rows);
        if x0 >= x1 || y0 >= y1 {
            return Some(());
        }
        let (w, h) = (self.cols - 1, self.rows - 1);
        for y in y0..y1 {
            for x in x0..x1 {
                let i = 2 * (y * w + x);
                if !test(i)? || !test(i + 1)? {
                    return Some(());
                }
            }
        }
        let start = 2 * w * h;
        for (active, offset, range) in [
            (y0 == 0, 0, x0..x1),
            (x1 == w, w, y0..y1),
            (y1 == h, w + h, w - x1..w - x0),
            (x0 == 0, 2 * w + h, h - y1..h - y0),
        ] {
            if active {
                for i in range {
                    let id = start + 3 * (offset + i);
                    if !test(id)? || !test(id + 1)? {
                        return Some(());
                    }
                }
            }
        }
        let base = self.positions[3 * self.cols * self.rows + 2];
        if p[2] - reach <= base && p[2] + reach >= base {
            for i in 0..2 * (w + h) {
                if !test(start + 3 * i + 2)? {
                    break;
                }
            }
        }
        Some(())
    }
}
