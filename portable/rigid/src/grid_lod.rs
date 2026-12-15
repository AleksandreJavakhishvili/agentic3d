//! Error-bounded coarsening for consistently split triangle grids.
//! Closed grids use the following equal-stride rule. Open strips use a
//! separate overlay check in strip.rs.
//! Equal integer strides on both axes preserve the diagonal in parameter
//! space. Each fine triangle lies in one coarse triangle. The displacement
//! is affine on it, so its norm is bounded by the three vertex errors.
mod screen;
mod strip;
pub fn screen(packet: &mut [f64]) -> i32 {
    screen::run(packet)
}
use crate::geometry::{add, cross, length, sub, V};
use crate::mesh_packet::{integer, meshes, take, transform};

#[derive(Clone, Copy)]
struct Grid {
    cols: usize,
    rows: usize,
}
impl Grid {
    fn quad(self, x: usize, y: usize) -> [usize; 6] {
        let a = y * self.cols;
        let b = (y + 1) % self.rows * self.cols;
        let j = (x + 1) % self.cols;
        [a + x, a + j, b + j, a + x, b + j, b + x]
    }
    fn cells(self) -> impl Iterator<Item = (usize, usize)> {
        (0..self.rows).flat_map(move |y| (0..self.cols).map(move |x| (x, y)))
    }
    fn reduced(self, k: usize) -> Self {
        Self {
            cols: self.cols / k,
            rows: self.rows / k,
        }
    }
    fn check(self, p: &[V], k: usize, limit: f64) -> Option<f64> {
        let mut worst: f64 = 0.;
        for (x, y) in self.reduced(k).cells() {
            let [a, b, c, _, _, d] = self.reduced(k).quad(x, y).map(|i| p[self.original(i, k)]);
            let (ab, ac, ad) = (sub(b, a), sub(c, a), sub(d, a));
            let lower = cross(ab, ac);
            let upper = cross(ac, ad);
            for j in 0..k {
                for i in 0..k {
                    let [v, w, z, _, _, t] = self.quad(x * k + i, y * k + j).map(|n| p[n]);
                    let u = i as f64 / k as f64;
                    let r = j as f64 / k as f64;
                    let approx = if i >= j {
                        add(add(a, ab, u - r), ac, r)
                    } else {
                        add(add(a, ad, r - u), ac, u)
                    };
                    let err = length(sub(v, approx));
                    if !err.is_finite() || err > limit {
                        return None;
                    }
                    worst = worst.max(err);
                    // Reject degenerate coarse faces and local orientation flips.
                    let n = cross(sub(w, v), sub(z, v));
                    let m = cross(sub(z, v), sub(t, v));
                    let f = crate::dot(&n, if i >= j { &lower } else { &upper });
                    let g = crate::dot(&m, if i > j { &lower } else { &upper });
                    if !f.is_finite() || !g.is_finite() || f <= 0. || g <= 0. {
                        return None;
                    }
                }
            }
        }
        Some(worst)
    }
    fn original(self, index: usize, k: usize) -> usize {
        let cols = self.cols / k;
        (index / cols * self.cols + index % cols) * k
    }
}

fn world_points(xyz: &[f64], obj: &[f64], scale: f64) -> Vec<V> {
    // Match GLB float32 vertex encoding. Translation cancels in each
    // difference, so omit it to avoid precision loss far from the origin.
    let mut matrix = [0.; 16];
    matrix[..12].copy_from_slice(&obj[2..14]);
    xyz.chunks_exact(3)
        .map(|p| {
            let point = std::array::from_fn::<_, 3, _>(|i| p[i] as f32 as f64);
            transform(&matrix, &point).map(|v| v * scale)
        })
        .collect()
}

// Prefix: output tolerance mm, output scale, normal component count.
// Mesh packet with one mesh, its normals before mesh records and all instances.
// Output: vertex count (zero keeps source), worst displacement, XYZ, normals, indices.
// Both algorithms remove six index entries per removed interior vertex.
fn solve(mut input: &[f64]) -> Option<Vec<f64>> {
    let h = take(&mut input, 5)?;
    let (limit, scale, count) = (h[0], h[1], integer(h[4])?);
    if !limit.is_finite()
        || limit <= 0.
        || !scale.is_finite()
        || scale <= 0.
        || h[3] != 1.
        || count == 0
    {
        return None;
    }
    let normals = take(&mut input, integer(h[2])?)?;
    let (xyz, indices) = meshes(&mut input, 1)?[0];
    if normals.len() != xyz.len()
        || normals.iter().any(|v| !v.is_finite())
        || count != input.len() / 18
        || input.len() % 18 != 0
    {
        return None;
    }
    let unchanged = || Some(vec![0., 0.]);
    let vertices = xyz.len() / 3;
    if indices.len() < vertices * 6 {
        return strip::reduce(xyz, normals, indices, input, scale, limit);
    }
    if indices.len() / 6 != vertices || indices.len() % 6 != 0 || vertices < 256 {
        return unchanged();
    }
    let cols = integer(indices[5])?;
    if cols < 16 || vertices % cols != 0 {
        return unchanged();
    }
    let grid = Grid {
        cols,
        rows: vertices / cols,
    };
    if grid.rows < 16
        || grid
            .cells()
            .zip(indices.chunks_exact(6))
            .any(|((x, y), face)| grid.quad(x, y).map(|v| v as f64) != face)
    {
        return unchanged();
    }
    let mut candidates: Vec<_> = [8, 4, 2]
        .into_iter()
        .filter(|k| cols % k == 0 && grid.rows % k == 0 && cols / k >= 8 && grid.rows / k >= 8)
        .map(|k| (k, 0f64))
        .collect();
    for obj in input.chunks_exact(18) {
        if candidates.is_empty() {
            return unchanged();
        }
        if obj[0] != 0. || obj.iter().any(|x| !x.is_finite()) {
            return None;
        }
        let world = world_points(xyz, obj, scale);
        candidates.retain_mut(|(k, error)| {
            if let Some(e) = grid.check(&world, *k, limit) {
                *error = error.max(e);
                true
            } else {
                false
            }
        });
    }
    let Some(&(k, worst)) = candidates.first() else {
        return unchanged();
    };
    let coarse = grid.reduced(k);
    let n = coarse.cols * coarse.rows;
    let mut result = vec![n as f64, worst];
    for attr in [xyz, normals] {
        for i in 0..n {
            let start = 3 * grid.original(i, k);
            result.extend_from_slice(&attr[start..start + 3]);
        }
    }
    for (x, y) in coarse.cells() {
        result.extend(coarse.quad(x, y).map(|i| i as f64));
    }
    Some(result)
}
pub fn run(packet: &mut [f64]) -> i32 {
    let Some(out) = solve(packet) else { return -1 };
    packet[..out.len()].copy_from_slice(&out);
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_input_is_rejected() {
        assert_eq!(run(&mut []), -1);
        assert_eq!(run(&mut [1., 1., 0., 1., 1., 0., 0.]), -1);
        assert_eq!(run(&mut [f64::NAN, 1., 0., 1., 1.]), -1);
    }
    #[test]
    fn folded_grid_does_not_pass_even_at_large_tolerance() {
        let grid = Grid { cols: 16, rows: 16 };
        let mut p: Vec<V> = grid
            .cells()
            .map(|(x, y)| {
                let a = x as f64 * std::f64::consts::TAU / 16.;
                let b = y as f64 * std::f64::consts::TAU / 16.;
                let r = 4. + a.cos();
                [r * b.cos(), r * b.sin(), a.sin()]
            })
            .collect();
        let err = grid.check(&p, 2, 1.).unwrap();
        assert!(err > 0.3 && err < 0.5);
        assert!(grid.check(&p, 2, err - 1e-6).is_none());
        p.swap(0, 1);
        assert!(grid.check(&p, 2, 100.).is_none());
    }
}
