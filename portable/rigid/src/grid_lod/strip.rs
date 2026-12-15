//! Longitudinal reduction with fixed boundary rings. The index order can
//! differ between a complete tube and a slice compacted by first use.
use super::{world_points, Grid};
use crate::geometry::{cross, length, lerp, sub, V};

struct Strip {
    grid: Grid,
    start: bool,
    end: bool,
    // Canonical start pole, rows, end pole -> source vertex numbers.
    order: Vec<usize>,
}

fn topology(grid: Grid, start: bool, end: bool) -> Vec<usize> {
    let mut out = Vec::new();
    let offset = start as usize;
    let c = grid.cols;
    if start {
        for x in 0..c {
            out.extend([0, 1 + (x + 1) % c, 1 + x]);
        }
    }
    for y in 0..grid.rows - 1 {
        for x in 0..c {
            out.extend(grid.quad(x, y).map(|i| i + offset));
        }
    }
    if end {
        let last = offset + (grid.rows - 1) * c;
        for x in 0..c {
            out.extend([last + x, last + (x + 1) % c, last + c]);
        }
    }
    out
}

impl Strip {
    fn parse(vertices: usize, indices: &[f64]) -> Option<Self> {
        if indices.len() < 72 {
            return None;
        }
        // A fan repeats its pole every three indices. A bridge advances
        // around the first ring every six indices until it wraps.
        let start = indices[0] == indices[6];
        let tail = &indices[indices.len() - 9..];
        let end = tail[2] == tail[5] && tail[5] == tail[8];
        let cols = if start {
            indices.chunks_exact(3).position(|f| f[1] == indices[2])? + 1
        } else {
            indices.chunks_exact(6).position(|f| f[1] == indices[0])? + 1
        };
        let body = vertices.checked_sub(start as usize + end as usize)?;
        if cols < 6 || body % cols != 0 || body / cols < 3 {
            return None;
        }
        let grid = Grid {
            cols,
            rows: body / cols,
        };
        let expected = topology(grid, start, end);
        if expected.len() != indices.len() {
            return None;
        }
        let mut order = vec![usize::MAX; vertices];
        let mut seen = vec![false; vertices];
        for (i, &v) in expected.into_iter().zip(indices) {
            let v = v as usize;
            if order[i] == usize::MAX {
                if seen[v] {
                    return None;
                }
                seen[v] = true;
                order[i] = v;
            } else if order[i] != v {
                return None;
            }
        }
        Some(Self {
            grid,
            start,
            end,
            order,
        })
    }

    fn row(&self, i: usize) -> &[usize] {
        let base = self.start as usize + i * self.grid.cols;
        &self.order[base..base + self.grid.cols]
    }

    fn error(&self, p: &[V], first: usize, k: usize, limit: f64) -> Option<f64> {
        let mut worst = 0f64;
        let low = self.row(first);
        let high = self.row(first + k);
        for x in 0..self.grid.cols {
            let right = (x + 1) % self.grid.cols;
            let [a, b, c, d] = [low[x], low[right], high[right], high[x]].map(|i| p[i]);
            let lower = cross(sub(b, a), sub(c, a));
            let upper = cross(sub(c, a), sub(d, a));
            for j in 0..k {
                let row = self.row(first + j);
                let next = self.row(first + j + 1);
                let [v, w, z, t] = [row[x], row[right], next[right], next[x]].map(|i| p[i]);
                // Overlay the two triangulations in strip coordinates.
                // Besides the original vertices, the new diagonal cuts
                // each intermediate ring at fraction j/k. It never crosses
                // a fine diagonal in its interior. Check all overlay vertices.
                if j > 0 {
                    let u = j as f64 / k as f64;
                    for delta in [sub(v, lerp(a, d, u)), sub(lerp(v, w, u), lerp(a, c, u))] {
                        let err = length(delta);
                        if !err.is_finite() || err > limit {
                            return None;
                        }
                        worst = worst.max(err);
                    }
                }
                let f = cross(sub(w, v), sub(z, v));
                let g = cross(sub(z, v), sub(t, v));
                for (fine, coarse, overlaps) in [
                    (&f, &lower, true),
                    (&f, &upper, j > 0),
                    (&g, &upper, true),
                    (&g, &lower, j + 1 < k),
                ] {
                    if overlaps {
                        let dot = crate::dot(fine, coarse);
                        if !dot.is_finite() || dot <= 0. {
                            return None;
                        }
                    }
                }
            }
        }
        Some(worst)
    }
}

pub(super) fn reduce(
    xyz: &[f64],
    normals: &[f64],
    indices: &[f64],
    instances: &[f64],
    scale: f64,
    limit: f64,
) -> Option<Vec<f64>> {
    let unchanged = || Some(vec![0., 0.]);
    let Some(strip) = Strip::parse(xyz.len() / 3, indices) else {
        return unchanged();
    };
    let Grid { cols, rows } = strip.grid;
    // A mesh alone does not distinguish a flat fan from the end of a
    // round cap. Protect enough rings for either, including the equator.
    let reserve = cols.div_ceil(4) - 1;
    let first = if strip.start { reserve } else { 0 };
    let last = (rows - 1).saturating_sub(if strip.end { reserve } else { 0 });
    if first + 2 > last {
        return unchanged();
    }
    // Partition into nested intervals. If any instance rejects a span,
    // its children may still be accepted. Only one world mesh is live.
    let mut spans = Vec::new();
    fn split(lo: usize, hi: usize, spans: &mut Vec<(usize, usize, Option<f64>)>) {
        if hi - lo < 2 {
            return;
        }
        spans.push((lo, hi, Some(0.)));
        let mid = lo + (hi - lo) / 2;
        split(lo, mid, spans);
        split(mid, hi, spans);
    }
    split(first, last, &mut spans);
    for obj in instances.chunks_exact(18) {
        if obj[0] != 0. || obj.iter().any(|v| !v.is_finite()) {
            return None;
        }
        let p = world_points(xyz, obj, scale);
        for (lo, hi, error) in &mut spans {
            if let Some(old) = *error {
                *error = strip.error(&p, *lo, *hi - *lo, limit).map(|e| old.max(e));
            }
        }
        if spans.iter().all(|s| s.2.is_none()) {
            return unchanged();
        }
    }
    let mut keep = vec![true; rows];
    let mut worst = 0f64;
    for (lo, hi, error) in spans {
        if let Some(e) = error {
            if keep[lo] && keep[hi] {
                keep[lo + 1..hi].fill(false);
                worst = worst.max(e);
            }
        }
    }
    let count = keep.iter().filter(|&&v| v).count();
    if count == rows {
        return unchanged();
    }
    let mut used = Vec::new();
    if strip.start {
        used.push(strip.order[0]);
    }
    for (i, yes) in keep.into_iter().enumerate() {
        if yes {
            used.extend_from_slice(strip.row(i));
        }
    }
    if strip.end {
        used.push(*strip.order.last()?);
    }
    let mut out = vec![used.len() as f64, worst];
    for attr in [xyz, normals] {
        for i in &used {
            out.extend_from_slice(&attr[i * 3..i * 3 + 3]);
        }
    }
    out.extend(
        topology(Grid { cols, rows: count }, strip.start, strip.end)
            .into_iter()
            .map(|i| i as f64),
    );
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn intermediate_ring_intersection_detects_twisted_quads() {
        // Linearly tapering octagons. Each fine vertex lies on a coarse
        // edge, yet the diagonal and ring disagree by sin(pi/8) at halfway.
        let grid = Grid { cols: 8, rows: 3 };
        let strip = Strip {
            grid,
            start: false,
            end: false,
            order: (0..24).collect(),
        };
        let p: Vec<_> = grid
            .cells()
            .map(|(i, j)| {
                let theta = i as f64 * std::f64::consts::TAU / 8.;
                let z = j as f64;
                [(1. + z) * theta.cos(), (1. + z) * theta.sin(), z]
            })
            .collect();
        let error = strip.error(&p, 0, 2, 0.4).unwrap();
        assert!((error - std::f64::consts::FRAC_PI_8.sin()).abs() < 1e-12);
        assert!(strip.error(&p, 0, 2, 0.38).is_none());
    }

    #[test]
    fn orientation_and_topology_reject_invalid_strips() {
        let grid = Grid { cols: 8, rows: 4 };
        let mut indices: Vec<_> = topology(grid, false, false)
            .into_iter()
            .map(|v| v as f64)
            .collect();
        let strip = Strip::parse(32, &indices).unwrap();
        indices[8] = indices[7];
        assert!(Strip::parse(32, &indices).is_none());
        let p: Vec<_> = grid
            .cells()
            .map(|(i, j)| {
                let theta = i as f64 * std::f64::consts::TAU / 8.;
                [theta.cos(), theta.sin(), [0., 2., 1., 3.][j]]
            })
            .collect();
        assert!(strip.error(&p, 0, 3, 100.).is_none());
    }
}
