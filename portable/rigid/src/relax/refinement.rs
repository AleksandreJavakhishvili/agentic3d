//! Sustained contact blocks in a joint velocity interval. Geometry and
//! factorization live for the interval, velocities are read after each update.
use super::{apply, endpoints, speed};
use crate::normal::Solver;
use std::collections::HashMap;

pub(crate) struct Block {
    first: usize,
    count: usize,
    packet: Vec<f64>,
    solver: Solver,
}

impl Block {
    // The sparse solver numbers dynamic endpoints locally. Fixed supports
    // still contribute velocity but never couple two equations.
    pub(crate) fn prepare(first: usize, axes: &[f64]) -> Option<Self> {
        let count = axes.len() / 66;
        let mut packet = vec![count as f64, 1.];
        let mut ids = HashMap::new();
        for row in axes.chunks_exact(66) {
            let mut pair = [0.; 2];
            for side in 0..2 {
                if row[side + 2] != 0. {
                    let next = ids.len() + 1;
                    pair[side] = *ids.entry(row[side] as usize).or_insert(next) as f64;
                }
            }
            let friction = row[20] > 0.;
            packet.extend(pair);
            packet.extend_from_slice(&row[2..19]);
            packet.extend([-1., 0., 0., if friction { 1. } else { 0. }]);
            if friction {
                for at in [22, 44] {
                    packet.extend(pair);
                    packet.extend_from_slice(&row[at + 2..at + 19]);
                }
            }
        }
        packet.resize(packet.len() + 4 * count, 0.);
        let mut solver = Solver::default();
        solver.run(&mut packet, false)?;
        packet[1] = 0.;
        Some(Self {
            first,
            count,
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
        let n = self.count;
        let axes = &axes[66 * self.first..66 * (self.first + n)];
        let loads = &mut loads[4 * self.first..4 * (self.first + n)];
        let at = self.packet.len() - 4 * n;
        let mut peak = None;
        for pass in 0..3 {
            let state = &mut self.packet[at..];
            let mut settled = true;
            for (i, row) in axes.chunks_exact(66).enumerate() {
                let (a, b) = endpoints(row, bodies);
                let residual = row[21] - speed(None, row, a, b);
                state[i] = loads[4 * i];
                state[n + i] = residual;
                if state[3 * n + i] != 0. && residual.abs() > 1e-11 {
                    settled = false;
                }
            }
            if pass > 0 && settled {
                break;
            }
            let Some(entries) = self.solver.run(&mut self.packet, pass > 0) else {
                break;
            };
            peak = peak.max(Some(entries));
            let state = &self.packet[at..];
            for (i, row) in axes.chunks_exact(66).enumerate() {
                if pass > 0 && state[3 * n + i] == 0. {
                    continue;
                }
                let delta = state[2 * n + i];
                loads[4 * i] += delta;
                if delta != 0. {
                    let (a, b) = endpoints(row, bodies);
                    apply(None, a, row, 0, delta);
                    apply(None, b, row, 1, -delta);
                }
            }
        }
        peak
    }
}
