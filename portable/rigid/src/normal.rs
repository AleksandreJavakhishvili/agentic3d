//! Sparse active-set contact and joint solve. No live body is changed here.
//! Rows arrive in breadth-first order. Reverse elimination limits fill.
use std::collections::HashMap;
type Column = Vec<(usize, f64)>;
struct Row {
    cap: f64, // negative means unilateral, infinity means unbounded
    hard: bool,
    values: Column, // diagonal first
}
struct Factor {
    columns: Vec<Column>,
    diagonal: Vec<f64>,
    entries: usize,
}
impl Factor {
    fn new(rows: &[Row], active: &[bool]) -> Option<Self> {
        let n = rows.len();
        let mut columns = vec![Column::new(); n];
        let mut diagonal = vec![0.; n];
        let mut entries = 0;
        // Preserve insertion order for deterministic floating point sums.
        let mut slots = HashMap::new();
        for (i, row) in rows.iter().enumerate() {
            if !active[i] {
                continue;
            }
            diagonal[i] = row.values[0].1;
            entries += 1;
            for &(j, v) in &row.values {
                if j < i && active[j] {
                    slots.insert((i, j), columns[i].len());
                    columns[i].push((j, v));
                    entries += 1;
                }
            }
        }
        let max_entries = 4096.max(64 * n);
        let mut products = 65536usize.max(256 * n);
        if entries > max_entries {
            return None;
        }
        const TOL: f64 = 1e-12;
        for i in (0..n).rev() {
            if !active[i] {
                continue;
            }
            let scale = rows[i].values[0].1;
            let (lower, rest) = columns.split_at_mut(i);
            let col = &mut rest[0];
            if diagonal[i] <= TOL * scale {
                // A redundant hard lock is allowed only with a null Schur
                // column. Its equation still participates in the residual test.
                if !rows[i].hard || diagonal[i].abs() > TOL * scale {
                    return None;
                }
                for &(j, x) in col.iter() {
                    if x.abs() / scale.sqrt() / rows[j].values[0].1.sqrt() > TOL {
                        return None;
                    }
                }
                diagonal[i] = 0.;
                continue;
            }
            products = products.checked_sub(col.len().checked_mul(col.len())?)?;
            diagonal[i] = diagonal[i].sqrt();
            for (_, x) in col.iter_mut() {
                *x /= diagonal[i];
            }
            for &(j, x) in col.iter() {
                diagonal[j] -= x * x;
                for &(k, y) in col.iter() {
                    if k >= j {
                        continue;
                    }
                    let slot = *slots.entry((j, k)).or_insert_with(|| {
                        entries += 1;
                        lower[j].push((k, 0.));
                        lower[j].len() - 1
                    });
                    if entries > max_entries {
                        return None;
                    }
                    lower[j][slot].1 -= x * y;
                }
            }
        }
        Some(Self {
            columns,
            diagonal,
            entries,
        })
    }
    fn solve(&self, rhs: &mut [f64]) {
        for i in (0..rhs.len()).rev() {
            if self.diagonal[i] == 0. {
                rhs[i] = 0.;
                continue;
            }
            rhs[i] /= self.diagonal[i];
            for &(j, v) in &self.columns[i] {
                rhs[j] -= v * rhs[i];
            }
        }
        for i in 0..rhs.len() {
            if self.diagonal[i] == 0. {
                continue;
            }
            for &(j, v) in &self.columns[i] {
                rhs[i] -= v * rhs[j];
            }
            rhs[i] /= self.diagonal[i];
        }
    }
}
#[derive(Default)]
pub struct Solver {
    geometry: Vec<f64>,
    rows: Vec<Row>,
    full: Option<Factor>,
}
// Tangential updates must preserve all normal speeds in this block.
fn coupled(row: &[f64], other: &[f64]) -> bool {
    row[23..]
        .chunks_exact(19)
        .any(|t| super::response(other, t, 0) != 0.)
}
impl Solver {
    // Each row has a 19-value packed axis followed by cap, hard lock,
    // compliance and a tangent flag. Only frictional rows carry two extra axes.
    fn load(&mut self, geometry: &[f64], n: usize) -> Option<()> {
        if self.rows.len() == n && self.geometry == geometry {
            return Some(());
        }
        let mut input = geometry;
        let mut rows: Vec<Row> = Vec::with_capacity(n);
        let mut axes = Vec::with_capacity(n);
        let mut links = vec![Vec::<usize>::new(); 2 * n + 1];
        let mut visited = vec![n; n];
        let mut budget = 4096.max(64 * n) - n;
        for i in 0..n {
            let row = input.get(..23)?;
            let (cap, hard, compliance) = (row[19], row[20], row[21]);
            if cap.is_nan()
                || !matches!(hard, 0. | 1.)
                || !matches!(row[22], 0. | 1.)
                || compliance < 0.
                || !compliance.is_finite()
            {
                return None;
            }
            let len = 23 + 38 * row[22] as usize;
            let axis = input.get(..len)?;
            input = &input[len..];
            if !axis[..19].iter().chain(&axis[23..]).all(|v| v.is_finite()) || coupled(axis, axis) {
                return None;
            }
            let diagonal = super::response(axis, axis, 0) + compliance;
            if !diagonal.is_finite() || diagonal <= 0. {
                return None;
            }
            let mut values = vec![(i, diagonal)];
            // Preserve endpoint and insertion order for identical residual sums.
            for &id in &axis[..2] {
                if id == 0. {
                    continue;
                }
                if id.fract() != 0. || id < 0. {
                    return None;
                }
                let neighbors = links.get_mut(id as usize)?;
                for &j in neighbors.iter() {
                    budget = budget.checked_sub(1)?;
                    if j == i {
                        return None;
                    }
                    if visited[j] == i {
                        continue;
                    }
                    visited[j] = i;
                    let other = axes[j];
                    if coupled(axis, other) || coupled(other, axis) {
                        return None;
                    }
                    let value = super::response(axis, other, 0);
                    if !value.is_finite() {
                        return None;
                    }
                    if value != 0. {
                        values.push((j, value));
                        rows[j].values.push((i, value));
                    }
                }
                neighbors.push(i);
            }
            rows.push(Row {
                cap,
                hard: hard == 1.,
                values,
            });
            axes.push(axis);
        }
        if !input.is_empty() {
            return None;
        }
        self.rows = rows;
        self.geometry.clear();
        self.geometry.extend_from_slice(geometry);
        self.full = None;
        Some(())
    }
    pub fn run(&mut self, packet: &mut [f64], refine: bool) -> Option<usize> {
        let n = *packet.first()? as usize;
        if !(2..=super::LIMIT).contains(&n)
            || packet[0] != n as f64
            || !(2 + 27 * n..=2 + 65 * n).contains(&packet.len())
            || !matches!(packet[1], 0. | 1.)
        {
            return None;
        }
        let (header, state) = packet.split_at_mut(packet.len() - 4 * n);
        self.load(&header[2..], n)?;
        if header[1] == 1. {
            return Some(0);
        }
        let (current, state) = state.split_at_mut(n);
        let (residual, state) = state.split_at_mut(n);
        let (delta, mask) = state.split_at_mut(n);
        let rows = &self.rows;
        let mut active: Vec<_> = (0..n)
            .map(|i| {
                if refine {
                    mask[i] == 1.
                } else {
                    rows[i].cap >= 0. || current[i] > 0. || residual[i] >= 0.
                }
            })
            .collect();
        let mut fixed = vec![0.; n];
        let mut peak = 0;
        for _ in 0..8 {
            let mut rhs = residual.to_vec();
            if !refine {
                for i in 0..n {
                    if active[i] {
                        continue;
                    }
                    delta[i] = fixed[i] - current[i];
                    for &(j, v) in &rows[i].values {
                        rhs[j] -= v * delta[i];
                    }
                }
            }
            let partial;
            let block = if active.iter().all(|a| *a) {
                if self.full.is_none() {
                    self.full = Some(Factor::new(rows, &active)?);
                }
                self.full.as_ref()?
            } else {
                partial = Factor::new(rows, &active)?;
                &partial
            };
            peak = peak.max(block.entries);
            block.solve(&mut rhs);
            let mut drop = None;
            for i in 0..n {
                if !active[i] {
                    continue;
                }
                delta[i] = rhs[i];
                let load = delta[i] + current[i];
                if !load.is_finite() {
                    return None;
                }
                let cap = rows[i].cap;
                fixed[i] = if cap < 0. {
                    load.max(0.)
                } else {
                    load.clamp(-cap, cap)
                };
                if fixed[i] != load {
                    drop = Some(i);
                }
            }
            if refine {
                return drop.is_none().then_some(peak);
            }
            if let Some(i) = drop {
                active[i] = false;
                continue;
            }
            let mut add = None;
            for i in 0..n {
                let mut gap = -residual[i];
                let mut magnitude = gap.abs();
                for &(j, v) in &rows[i].values {
                    let term = v * delta[j];
                    magnitude += term.abs();
                    gap += term;
                }
                if !gap.is_finite() {
                    return None;
                }
                let roundoff = (rows[i].values.len() + 2) as f64 * f64::EPSILON * magnitude;
                if active[i] {
                    if gap.abs() > 1e-10 + roundoff {
                        return None;
                    }
                } else if (if fixed[i] > 0. { -gap } else { gap }) < -1e-10 {
                    add = Some(i);
                }
            }
            if let Some(i) = add {
                active[i] = true;
                continue;
            }
            for i in 0..n {
                mask[i] = active[i] as u8 as f64;
            }
            return Some(peak);
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn chain(n: usize) -> Vec<f64> {
        let mut p = vec![0.; 2 + 27 * n];
        p[0] = n as f64;
        for i in 0..n {
            let row = &mut p[2 + i * 23..];
            row[..5].copy_from_slice(&[(i + 1) as f64, (i + 2) as f64, 1., 1., 1.]);
            row[19] = -1.;
        }
        p
    }
    #[test]
    fn release_and_reload() {
        let mut p = chain(2);
        p[50] = 3.;
        p[51] = -2.;
        let mut s = Solver::default();
        assert!(s.run(&mut p, false).is_some());
        assert!((p[52] - 1.5).abs() < 1e-12);
        assert_eq!(&p[53..], &[0., 1., 0.]);
        p[51] = -1.;
        assert!(s.run(&mut p, false).is_some());
        assert!((p[52] - 5. / 3.).abs() < 1e-12 && (p[53] - 1. / 3.).abs() < 1e-12);
        p[2] = 5.;
        assert!(s.run(&mut p, false).is_none());
        assert!(s.run(&mut [], false).is_none());
    }
    #[test]
    fn reject_dense_and_malformed_layouts() {
        let mut s = Solver::default();
        let mut p = chain(150);
        for i in 0..150 {
            p[2 + i * 23] = 1.;
        }
        assert!(s.run(&mut p, false).is_none());
        let mut p = chain(2);
        p[24] = 1.;
        assert!(s.run(&mut p, false).is_none());
        p[24] = 0.;
        p[6] = f64::NAN;
        assert!(s.run(&mut p, false).is_none());
    }
}
