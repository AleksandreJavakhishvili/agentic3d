//! Normal equations shared by sustained joint contacts, independent contacts
//! and compliant springs. Matrix IDs are local. Speeds use all live endpoints,
//! including prescribed motion on supports omitted from the matrix.
use super::{apply, endpoints, speed};
use crate::{normal::Solver, packet_index as index, LIMIT};
use std::collections::HashMap;
pub(crate) mod links;
mod springs;

#[derive(Clone, Copy)]
struct Equation<'a> {
    axis: &'a [f64],
    tangents: Option<(&'a [f64], &'a [f64])>,
    slot: usize,
    target: f64,
    cap: f64,
    hard: bool,
    compliance: f64,
}

impl<'a> Equation<'a> {
    fn spring(axis: &'a [f64], slot: usize, bilateral: bool) -> Self {
        Self {
            axis,
            tangents: None,
            slot,
            target: 0.,
            cap: if bilateral { f64::INFINITY } else { -1. },
            hard: false,
            compliance: 0.,
        }
    }
    fn speed(&self, bodies: &[f64]) -> f64 {
        let r = self.axis;
        speed(
            None,
            r,
            &bodies[(r[0] as usize - 1) * 6..],
            &bodies[(r[1] as usize - 1) * 6..],
        )
    }
    fn residual(&self, bodies: &[f64], loads: &[f64]) -> f64 {
        self.target - self.speed(bodies) - self.compliance * loads[self.slot]
    }
    fn push(&self, bodies: &mut [f64], delta: f64) {
        if delta == 0. {
            return;
        }
        let (a, b) = endpoints(self.axis, bodies);
        apply(None, a, self.axis, 0, delta);
        apply(None, b, self.axis, 1, -delta);
    }
}

fn assemble<'a>(rows: impl ExactSizeIterator<Item = Equation<'a>>) -> Vec<f64> {
    let count = rows.len();
    let mut packet = Vec::with_capacity(2 + 27 * count);
    packet.extend([count as f64, 0.]);
    let mut ids = HashMap::new();
    for row in rows {
        let mut pair = [0.; 2];
        for side in 0..2 {
            if row.axis[side + 2] != 0. {
                let next = ids.len() + 1;
                pair[side] = *ids.entry(row.axis[side] as usize).or_insert(next) as f64;
            }
        }
        packet.extend(pair);
        packet.extend_from_slice(&row.axis[2..19]);
        packet.extend([
            row.cap,
            row.hard as u8 as f64,
            row.compliance,
            row.tangents.is_some() as u8 as f64,
        ]);
        if let Some((u, v)) = row.tangents {
            for t in [u, v] {
                packet.extend(pair);
                packet.extend_from_slice(&t[2..19]);
            }
        }
    }
    packet.resize(packet.len() + 4 * count, 0.);
    packet
}

fn correct<'a>(
    solver: &mut Solver,
    packet: &mut [f64],
    rows: impl ExactSizeIterator<Item = Equation<'a>> + Clone,
    loads: &mut [f64],
    bodies: &mut [f64],
) -> Option<usize> {
    let n = rows.len();
    let at = packet.len() - 4 * n;
    let mut peak = None;
    for pass in 0..3 {
        let state = &mut packet[at..];
        let mut settled = true;
        for (i, row) in rows.clone().enumerate() {
            let residual = row.residual(bodies, loads);
            state[i] = loads[row.slot];
            state[n + i] = residual;
            if state[3 * n + i] != 0. && residual.abs() > 1e-11 {
                settled = false;
            }
        }
        if pass > 0 && settled {
            break;
        }
        let Some(entries) = solver.run(packet, pass > 0) else {
            break;
        };
        peak = peak.max(Some(entries));
        let state = &packet[at..];
        for (i, row) in rows.clone().enumerate() {
            if pass > 0 && state[3 * n + i] == 0. {
                continue;
            }
            let delta = state[2 * n + i];
            loads[row.slot] += delta;
            row.push(bodies, delta);
        }
    }
    peak
}

pub(crate) struct Block {
    first: usize,
    count: usize,
    packet: Vec<f64>,
    solver: Solver,
}
fn contacts(axes: &[f64]) -> impl ExactSizeIterator<Item = Equation<'_>> + Clone {
    axes.chunks_exact(66).enumerate().map(|(i, r)| Equation {
        axis: r,
        tangents: (r[20] > 0.).then_some((&r[22..], &r[44..])),
        slot: 4 * i,
        target: r[21],
        cap: -1.,
        hard: false,
        compliance: 0.,
    })
}
pub(super) fn independent(axes: &[f64], loads: &mut [f64], bodies: &mut [f64]) -> Option<usize> {
    if axes.len() < 132 {
        return None;
    }
    let mut packet = assemble(contacts(axes));
    correct(
        &mut Solver::default(),
        &mut packet,
        contacts(axes),
        loads,
        bodies,
    )
}
impl Block {
    pub(crate) fn prepare(first: usize, axes: &[f64]) -> Option<Self> {
        let mut packet = assemble(contacts(axes));
        let mut solver = Solver::default();
        packet[1] = 1.;
        solver.run(&mut packet, false)?;
        packet[1] = 0.;
        Some(Self {
            first,
            count: axes.len() / 66,
            packet,
            solver,
        })
    }
    pub(crate) fn correct(
        &mut self,
        axes: &[f64],
        loads: &mut [f64],
        bodies: &mut [f64],
    ) -> Option<usize> {
        let end = self.first + self.count;
        correct(
            &mut self.solver,
            &mut self.packet,
            contacts(&axes[66 * self.first..66 * end]),
            &mut loads[4 * self.first..4 * end],
            bodies,
        )
    }
}

// Header: row count, body count, operation, three diagnostic outputs.
// Geometry precedes one load per row and six velocities per body.
fn solve(p: &mut [f64], solver: &mut Solver) -> Option<i32> {
    let (header, rest) = p.split_at_mut_checked(6)?;
    let n = index(header[0], LIMIT)?;
    let m = index(header[1], 2 * n)?;
    let mode = index(header[2], 2)?;
    if n == 0 || !rest.iter().all(|v| v.is_finite()) {
        return None;
    }
    let (data, state) = rest.split_at_mut(rest.len().checked_sub(n + 6 * m)?);
    let (loads, bodies) = state.split_at_mut(n);
    let mut data: &[f64] = data;
    let mut rows = Vec::with_capacity(n);
    for slot in 0..n {
        let (axis, tail) = data.split_at_checked(24)?;
        data = tail;
        if index(axis[0], m)? == 0
            || index(axis[1], m)? == 0
            || axis[0] == axis[1]
            || axis[2] < 0.
            || axis[3] < 0.
        {
            return None;
        }
        if mode == 2 {
            // Spring axis: gain, bias, driven endpoint speed, bilateral flag, effective mass.
            if axis[19] < 0. || axis[23] <= 0. {
                return None;
            }
            let bilateral = index(axis[22], 1)? == 1;
            rows.push(Equation::spring(axis, slot, bilateral));
        } else {
            let tangents = if index(axis[22], 1)? == 1 {
                let (pair, tail) = data.split_at_checked(38)?;
                data = tail;
                if pair[..4] != axis[..4] || pair[19..23] != axis[..4] {
                    return None;
                }
                Some(pair.split_at(19))
            } else {
                None
            };
            let cap = if axis[19] == -2. {
                f64::INFINITY
            } else {
                axis[19]
            };
            if (cap < 0. && cap != -1.) || axis[21] < 0. {
                return None;
            }
            rows.push(Equation {
                axis,
                tangents,
                slot,
                target: axis[23],
                cap,
                hard: index(axis[20], 1)? == 1,
                compliance: axis[21],
            });
        }
    }
    if !data.is_empty() {
        return None;
    }
    header[3..].fill(0.);
    if mode == 2 {
        springs::solve(&mut rows, loads, bodies, solver, &mut header[3..])?;
    } else {
        let mut packet = assemble(rows.iter().copied());
        if mode == 1 {
            packet[1] = 1.;
            return Some(solver.run(&mut packet, false).is_some() as i32);
        }
        let Some(peak) = correct(solver, &mut packet, rows.iter().copied(), loads, bodies) else {
            return Some(0);
        };
        header[3] = peak as f64;
    }
    state.iter().all(|v| v.is_finite()).then_some(1)
}

pub(crate) fn run(packet: &mut [f64]) -> i32 {
    crate::NORMAL.with_borrow_mut(|s| solve(packet, s).unwrap_or(-1))
}

#[cfg(test)]
mod tests {
    use super::*;

    // One dynamic body rests against a moving support. A parallel second
    // support is separating and must not acquire a tensile reaction.
    fn supports() -> Vec<f64> {
        let mut p = vec![0.; 6 + 2 * 24 + 2 + 3 * 6];
        p[..3].copy_from_slice(&[2., 3., 0.]);
        for i in 0..2 {
            let at = 6 + 24 * i;
            p[at..at + 5].copy_from_slice(&[1., 2. + i as f64, 1., 0., 1.]);
            p[at + 19] = -1.;
        }
        p[56 + 6] = 2.;
        p[56 + 12] = -1.;
        p
    }

    #[test]
    fn preparation_reads_fresh_support_velocities_after_reuse() {
        let mut p = supports();
        p[2] = 1.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(&p[54..57], &[0.; 3]);
        p[2] = 0.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(&p[54..57], &[2., 0., 2.]);
        p[56 + 6] = 1.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(&p[54..57], &[1., 0., 1.]);
        assert_eq!(p[56 + 12], -1.);
    }

    #[test]
    fn incomplete_geometry_and_bad_tangents_never_publish_impulses() {
        let mut p = supports();
        for len in 0..p.len() {
            let mut bad = p[..len].to_vec();
            assert_eq!(run(&mut bad), -1);
            assert_eq!(bad, &p[..len]);
        }
        p[6 + 22] = 1.;
        p.splice(30..30, [0.; 38]);
        let before = p.clone();
        assert_eq!(run(&mut p), -1);
        assert_eq!(p, before);
    }
}
