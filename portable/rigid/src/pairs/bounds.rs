//! Freeze link bounds for one ordered projection pass. Coarse bins
//! only remove impossible pairs. Test surviving bounds at full precision.
use super::{point, Layer, JOINT};
#[derive(Default)]
pub struct Bounds {
    boxes: Vec<[f64; 6]>,
    order: Vec<usize>,
    bins: Vec<[usize; 4]>,
    masks: Vec<[[u32; 16]; 4]>,
    axis: usize,
}
impl Bounds {
    pub fn build(
        &mut self,
        data: &[f64],
        previous: Option<&[f64]>,
        owners: &[usize],
        layers: &[Layer],
    ) {
        let n = owners.len() * 2;
        self.boxes.resize(n, [0.; 6]);
        let origin = point(data, 0, JOINT);
        let mut spread = [0.; 3];
        for (i, b) in self.boxes.iter_mut().enumerate() {
            let r = layers[owners[i / 2]].radius;
            let mid = point(data, i, JOINT);
            let end = point(data, i, super::end(i));
            for k in 0..3 {
                if i % 2 == 0 {
                    spread[k] += (mid[k] - origin[k]).abs()
                }
                b[k] = (mid[k] - r).min(end[k]);
                b[k + 3] = (mid[k] + r).max(end[k]);
            }
            if let Some(old) = previous {
                let mid = point(old, i, JOINT);
                let end = point(old, i, super::end(i));
                for k in 0..3 {
                    b[k] = b[k].min(mid[k] - r).min(end[k]);
                    b[k + 3] = b[k + 3].max(mid[k] + r).max(end[k]);
                }
            }
        }
        let [x, y, z] = spread;
        self.axis = if x >= y && x >= z {
            0
        } else if y >= z {
            1
        } else {
            2
        };
        self.order.clear();
        self.order.extend(0..n);
        self.order.sort_unstable_by(|&i, &j| {
            self.boxes[i][self.axis]
                .partial_cmp(&self.boxes[j][self.axis])
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(i.cmp(&j))
        });
        self.masks.clear();
        if n < 2048 {
            return;
        }
        self.masks.resize(n.div_ceil(32), [[0; 16]; 4]);
        self.bins.resize(n, [0; 4]);
        for d in 0..2 {
            let k = (self.axis + d + 1) % 3;
            let mut lo = f64::INFINITY;
            let mut hi = f64::NEG_INFINITY;
            for b in &self.boxes {
                lo = lo.min(b[k]);
                hi = hi.max(b[k + 3]);
            }
            let bin = |x: f64| (((x - lo) * 16. / (hi - lo)) as usize).min(15);
            for (m, &i) in self.order.iter().enumerate() {
                let b = self.boxes[i];
                let (l, r) = (bin(b[k]), bin(b[k + 3]));
                let block = &mut self.masks[m / 32];
                block[2 * d][l] |= 1 << (m % 32);
                block[2 * d + 1][r] |= 1 << (m % 32);
                self.bins[m][2 * d] = r;
                self.bins[m][2 * d + 1] = l;
            }
            for block in &mut self.masks {
                for j in 1..16 {
                    block[2 * d][j] |= block[2 * d][j - 1];
                    block[2 * d + 1][15 - j] |= block[2 * d + 1][16 - j];
                }
            }
        }
    }
    pub fn visit(&self, mut pair: impl FnMut(usize, usize) -> Result<(), i32>) -> Result<(), i32> {
        let x = self.axis;
        let (y, z) = ((x + 1) % 3, (x + 2) % 3);
        for (m, &i) in self.order.iter().enumerate() {
            let a = self.boxes[i];
            let mut l = m + 1;
            while l < self.order.len() {
                if !self.masks.is_empty() {
                    let [s, t, u, v] = self.bins[m];
                    let b = &self.masks[l / 32];
                    let bits = b[0][s] & b[1][t] & b[2][u] & b[3][v] & (u32::MAX << (l % 32));
                    if bits == 0 {
                        if self.boxes[self.order[l]][x] > a[x + 3] {
                            break;
                        }
                        l = (l / 32 + 1) * 32;
                        continue;
                    }
                    l = l / 32 * 32 + bits.trailing_zeros() as usize;
                }
                let j = self.order[l];
                let b = self.boxes[j];
                if b[x] > a[x + 3] {
                    break;
                }
                if i / 2 != j / 2
                    && a[y] <= b[y + 3]
                    && b[y] <= a[y + 3]
                    && a[z] <= b[z + 3]
                    && b[z] <= a[z + 3]
                {
                    pair(i, j)?;
                }
                l += 1;
            }
        }
        Ok(())
    }
}
