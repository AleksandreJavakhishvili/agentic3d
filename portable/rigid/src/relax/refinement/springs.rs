//! Predicted velocities are shared by every active link, including links
//! with an explicit undamped kick. Only compliant links need refinement.
use super::{assemble, correct, Equation, Solver};
use crate::islands;

pub(super) fn solve(
    rows: &mut [Equation],
    loads: &mut [f64],
    bodies: &mut [f64],
    solver: &mut Solver,
    stats: &mut [f64],
) -> Option<()> {
    for _ in 0..12 {
        let mut peak = 0f64;
        for row in rows.iter() {
            let r = row.axis;
            let load = loads[row.slot];
            let residual = r[20] - r[19] * (row.speed(bodies) + r[21]) - load;
            let next = load + residual / (1. + r[19] / r[23]);
            if !next.is_finite() {
                return None;
            }
            let next = if row.cap < 0. { next.max(0.) } else { next };
            let delta = next - load;
            row.push(bodies, delta);
            loads[row.slot] = next;
            peak = peak.max(delta.abs());
        }
        if peak < 1e-10 {
            return Some(());
        }
    }
    for row in rows.iter_mut() {
        let r = row.axis;
        if r[19] > 0. {
            row.target = r[20] / r[19] - r[21];
            row.compliance = 1. / r[19];
        }
    }
    let mut scratch = Vec::new();
    islands::visit(
        rows.len(),
        |i| {
            let r = rows[i].axis;
            [0, 1].map(|s| {
                if r[19] > 0. && r[s + 2] != 0. {
                    r[s] as usize
                } else {
                    0
                }
            })
        },
        |order| {
            if order.len() < 2 {
                return;
            }
            let group: Vec<_> = order.iter().map(|&i| rows[i]).collect();
            let mut packet = assemble(group.iter().copied());
            if correct(solver, &mut packet, group.iter().copied(), loads, bodies).is_some() {
                stats[0] += 1.;
            } else {
                scratch.resize(bodies.len(), 0.);
                if matrix_free(&group, loads, bodies, &mut scratch) {
                    stats[1] += 1.;
                } else {
                    stats[2] += 1.;
                }
            }
        },
    )
}

// Apply J M^-1 J^T + compliance in two sweeps without building the
// dense response of a hub. Clear only endpoints used by this island.
fn multiply(rows: &[Equation], x: &[f64], product: &mut [f64], scratch: &mut [f64]) {
    for row in rows {
        for &id in &row.axis[..2] {
            let at = (id as usize - 1) * 6;
            scratch[at..at + 6].fill(0.);
        }
    }
    for (row, &value) in rows.iter().zip(x) {
        row.push(scratch, value);
    }
    for (i, row) in rows.iter().enumerate() {
        product[i] = row.speed(scratch) + row.compliance * x[i];
    }
}

fn matrix_free(
    rows: &[Equation],
    loads: &mut [f64],
    bodies: &mut [f64],
    scratch: &mut [f64],
) -> bool {
    let n = rows.len();
    let rhs: Vec<_> = rows.iter().map(|r| r.residual(bodies, loads)).collect();
    let mut active: Vec<_> = rows
        .iter()
        .enumerate()
        .map(|(i, r)| r.cap >= 0. || loads[r.slot] > 0. || rhs[i] > 0.)
        .collect();
    let mut delta = vec![0.; n];
    let mut product = vec![0.; n];
    let mut residual = vec![0.; n];
    let mut direction = vec![0.; n];
    // Compliance-preconditioned conjugate gradients. The work budget
    // spans all changes of the active tension-only cable set.
    let mut budget = 128;
    for _ in 0..8 {
        for i in 0..n {
            delta[i] = if active[i] { 0. } else { -loads[rows[i].slot] };
        }
        multiply(rows, &delta, &mut product, scratch);
        for i in 0..n {
            residual[i] = if active[i] { rhs[i] - product[i] } else { 0. };
        }
        let mut previous = 0.;
        direction.fill(0.);
        while budget > 0 {
            budget -= 1;
            let mut norm = 0.;
            let mut peak = 0f64;
            for i in 0..n {
                norm += residual[i] * residual[i] / rows[i].compliance;
                peak = peak.max(residual[i].abs());
            }
            if !norm.is_finite() {
                return false;
            }
            if peak <= 1e-11 {
                break;
            }
            let beta = if previous != 0. { norm / previous } else { 0. };
            for i in 0..n {
                direction[i] = residual[i] / rows[i].compliance + beta * direction[i];
            }
            multiply(rows, &direction, &mut product, scratch);
            let curvature: f64 = direction.iter().zip(&product).map(|(x, y)| x * y).sum();
            if !curvature.is_finite() || curvature <= 0. {
                return false;
            }
            let step = norm / curvature;
            for i in 0..n {
                if active[i] {
                    delta[i] += step * direction[i];
                    residual[i] -= step * product[i];
                }
            }
            previous = norm;
        }
        // Recompute the physical residual before publishing any increment.
        multiply(rows, &delta, &mut product, scratch);
        let mut changed = false;
        for i in 0..n {
            let gap = product[i] - rhs[i];
            let load = loads[rows[i].slot] + delta[i];
            if !gap.is_finite()
                || !load.is_finite()
                || (active[i] && gap.abs() > 1e-8 + 1e-12 * rhs[i].abs())
            {
                return false;
            }
            if rows[i].cap < 0. && (if active[i] { load < 0. } else { gap < -1e-10 }) {
                active[i] = !active[i];
                changed = true;
            }
        }
        if !changed {
            for (row, d) in rows.iter().zip(delta) {
                loads[row.slot] += d;
                row.push(bodies, d);
            }
            return true;
        }
    }
    false
}
