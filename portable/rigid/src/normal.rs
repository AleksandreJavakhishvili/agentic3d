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
    matrix: Vec<f64>,
    rows: Vec<Row>,
    full: Option<Factor>,
}
impl Solver {
    fn load(&mut self, matrix: &[f64], n: usize) -> Option<()> {
        if self.matrix == matrix && self.rows.len() == n {
            return Some(());
        }
        let mut input = matrix.iter().copied();
        let mut rows = Vec::with_capacity(n);
        for i in 0..n {
            let cap = input.next()?;
            let hard = input.next()? == 1.;
            let count = input.next()? as usize;
            if cap.is_nan() || count == 0 || count > n || count > input.len() / 2 {
                return None;
            }
            let mut values = Vec::with_capacity(count);
            for k in 0..count {
                let j = input.next()? as usize;
                let v = input.next()?;
                if j >= n || !v.is_finite() || (k == 0 && (i != j || v <= 0.)) {
                    return None;
                }
                values.push((j, v));
            }
            rows.push(Row { cap, hard, values });
        }
        if input.len() != 0 {
            return None;
        }
        self.rows = rows;
        self.matrix = matrix.to_vec();
        self.full = None;
        Some(())
    }
    pub fn run(&mut self, packet: &mut [f64], refine: bool) -> Option<usize> {
        let n = *packet.first()? as usize;
        if !(2..=super::LIMIT).contains(&n)
            || packet.len() < 9 * n + 1
            || packet.len() > 1 + 7 * n + 2 * 4096.max(128 * n)
        {
            return None;
        }
        let (matrix, state) = packet.split_at_mut(packet.len() - 4 * n);
        self.load(&matrix[1..], n)?;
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
    #[test]
    fn release_and_reload() {
        // Two contacts coupled through the center body.
        let mut p = [
            2., -1., 0., 2., 0., 2., 1., -1., -1., 0., 2., 1., 2., 0., -1., 0., 0., 3., -2., 0.,
            0., 0., 0.,
        ];
        let mut s = Solver::default();
        assert!(s.run(&mut p, false).is_some());
        assert!((p[19] - 1.5).abs() < 1e-12);
        assert_eq!(&p[20..], &[0., 1., 0.]);
        p[18] = -1.;
        assert!(s.run(&mut p, false).is_some());
        assert!((p[19] - 5. / 3.).abs() < 1e-12 && (p[20] - 1. / 3.).abs() < 1e-12);
        p[4] = 3.;
        assert!(s.run(&mut p, false).is_none());
        assert!(s.run(&mut [], false).is_none());
    }
}
