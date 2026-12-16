//! Compare world-space vertex motion on a uniform subgrid of a trajectory.
//! Extra pose samples (contact edges and authored keys) can be arbitrarily
//! close and must not change the finite difference interval.
use super::{integer, take, V};
use crate::geometry::{length, scale, sub};

#[derive(Default, Clone)]
struct History {
    points: [V; 2],
    velocities: [V; 2],
}

pub(super) struct Rates<'a> {
    indices: &'a [f64],
    hz: f64,
    history: Vec<History>,
    // Source, delivered, and vector difference for speed, then acceleration.
    peaks: [[f64; 3]; 6],
    next: usize,
    // A looping packet samples the left limit before the exact endpoint.
    opening: Option<Vec<History>>,
    seam: [[f64; 3]; 6],
    endpoint: bool,
}

impl<'a> Rates<'a> {
    pub fn read(p: &mut &'a [f64], count: usize, steps: usize, looping: bool) -> Option<Self> {
        let header = take(p, 2)?;
        let n = integer(header[1])?;
        if !(3..=4096).contains(&n)
            || n + usize::from(looping) > steps
            || count > 1_000_000
            || !header[0].is_finite()
            || header[0] <= 0.
        {
            return None;
        }
        let indices = take(p, n)?;
        if indices[0] != 0.
            || integer(indices[n - 1])? != steps - 1 - usize::from(looping)
            || indices
                .windows(2)
                .any(|w| w[1] <= w[0] || integer(w[1]).is_none())
        {
            return None;
        }
        Some(Self {
            indices,
            hz: (n - 1) as f64 / header[0],
            history: vec![History::default(); count],
            peaks: [[-1., 0., 0.]; 6],
            next: 0,
            opening: looping.then(|| vec![History::default(); count]),
            seam: [[-1., 0., 0.]; 6],
            endpoint: false,
        })
    }

    pub fn begin(&mut self, step: usize) -> bool {
        if self.next == self.indices.len() && self.opening.is_some() {
            self.endpoint = true;
            return true;
        }
        if self.indices.get(self.next) != Some(&(step as f64)) {
            return false;
        }
        self.next += 1;
        true
    }

    pub fn observe(&mut self, vertex: usize, points: [V; 2]) -> Option<()> {
        let prev = &mut self.history[vertex];
        let delta = |a: [V; 2], b: [V; 2]| std::array::from_fn(|i| scale(sub(a[i], b[i]), self.hz));
        if self.endpoint {
            let first = self.opening.as_ref()?[vertex].points;
            let end = self.indices[self.next - 1] + 1.;
            record(&mut self.seam, 0, vertex, end, difference(points, first))?;
            return Some(());
        }
        if let Some(opening) = &mut self.opening {
            if self.next == 1 {
                opening[vertex].points = points
            }
            if self.next == 2 {
                opening[vertex].velocities = delta(points, prev.points)
            }
            if self.next == self.indices.len() {
                let first = &opening[vertex];
                let step = self.indices[self.next - 1];
                record(
                    &mut self.seam,
                    0,
                    vertex,
                    step,
                    difference(points, first.points),
                )?;
                let incoming = delta(points, prev.points);
                record(
                    &mut self.seam,
                    3,
                    vertex,
                    step,
                    difference(first.velocities, incoming),
                )?;
                // Adjacent velocity intervals straddle the restart.
                record(
                    &mut self.peaks,
                    3,
                    vertex,
                    step,
                    delta(first.velocities, incoming),
                )?;
            }
        }
        if self.next >= 2 {
            let velocity = delta(points, prev.points);
            record(
                &mut self.peaks,
                0,
                vertex,
                self.indices[self.next - 1],
                velocity,
            )?;
            if self.next >= 3 {
                record(
                    &mut self.peaks,
                    3,
                    vertex,
                    self.indices[self.next - 2],
                    delta(velocity, prev.velocities),
                )?;
            }
            prev.velocities = velocity;
        }
        prev.points = points;
        Some(())
    }

    pub fn append(self, output: &mut Vec<f64>) {
        output.extend(self.peaks.into_iter().flatten());
        if self.opening.is_some() {
            output.extend(self.seam.into_iter().flatten());
        }
    }
}

fn difference(a: [V; 2], b: [V; 2]) -> [V; 2] {
    std::array::from_fn(|i| sub(a[i], b[i]))
}

fn record(
    peaks: &mut [[f64; 3]; 6],
    offset: usize,
    vertex: usize,
    step: f64,
    [a, b]: [V; 2],
) -> Option<()> {
    for (i, v) in [a, b, sub(b, a)].into_iter().enumerate() {
        let magnitude = length(v);
        if !magnitude.is_finite() {
            return None;
        }
        let peak = &mut peaks[offset + i];
        if magnitude > peak[0] {
            *peak = [magnitude, step, vertex as f64]
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parabola_and_reversed_direction_ignore_extra_keys() {
        let mut rates = Rates::read(&mut &[1., 3., 0., 2., 3.][..], 2, 4, false).unwrap();
        for (i, x) in [0., 999., 0.25, 1.].into_iter().enumerate() {
            if rates.begin(i) {
                rates.observe(0, [[0.; 3]; 2]).unwrap();
                rates.observe(1, [[x, 0., 0.], [-x, 0., 0.]]).unwrap();
            }
        }
        assert_eq!(rates.peaks[0], [1.5, 3., 1.]);
        assert_eq!(rates.peaks[2], [3., 3., 1.]);
        assert_eq!(rates.peaks[3], [2., 2., 1.]);
        assert_eq!(rates.peaks[5], [4., 2., 1.]);
    }
    #[test]
    fn seam_records_reversals_and_restarts_even_with_a_reset_key() {
        let mut rates = Rates::read(&mut &[1., 5., 0., 1., 2., 3., 4.][..], 1, 6, true).unwrap();
        for (i, x) in [0., 1., 1.5, 1., 0., 0.].into_iter().enumerate() {
            assert!(rates.begin(i));
            rates.observe(0, [[x, 0., 0.], [i as f64, 0., 0.]]).unwrap();
        }
        assert_eq!(rates.seam[0][0], 0.);
        assert_eq!(rates.seam[1][0], 5.);
        assert_eq!(rates.seam[3][0], 8.);
        assert_eq!(rates.seam[4][0], 0.);
        assert_eq!(rates.peaks[3], [32., 4., 0.]);
    }

    #[test]
    fn invalid_uniform_grid_is_rejected() {
        for grid in [
            [0., 3., 0., 1., 2.],
            [1., 3., 0., 0., 2.],
            [1., 3., 0., 0.5, 2.],
            [1., 3., 0., 1., 3.],
        ] {
            assert!(Rates::read(&mut &grid[..], 1, 3, false).is_none());
        }
    }
}
