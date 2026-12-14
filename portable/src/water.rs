//! Closed, flat-bottom pond. Standalone tests from the studio root:
//! rustc --edition=2021 --test portable/src/water.rs -o /tmp/water-tests && /tmp/water-tests

const SIDE: f64 = 12.0;
const DEPTH: f64 = 1.0;
const G: f64 = 9.81;
const TICK: f64 = 1.0 / 60.0;
const DENSITY: f64 = 1000.0;

// Conserved depth h and depth-integrated discharges hu, hv.
type Cell = [f64; 3];

struct Pond {
    n: usize,
    dx: f64,
    cells: Vec<Cell>,
    next: Vec<Cell>,
}

fn coordinate(i: usize, dx: f64) -> f64 {
    (i as f64 + 0.5) * dx - SIDE / 2.0
}

impl Pond {
    fn new(n: usize, amplitude: f64) -> Self {
        let dx = SIDE / n as f64;
        let mut cells = Vec::with_capacity(n * n);
        let sigma = 1.2;
        for j in 0..n {
            let y = coordinate(j, dx);
            for i in 0..n {
                let x = coordinate(i, dx);
                let bump = amplitude * (-(x * x + y * y) / (2.0 * sigma * sigma)).exp();
                cells.push([DEPTH + bump, 0.0, 0.0]);
            }
        }
        Self {
            n,
            dx,
            cells,
            next: vec![[0.0; 3]; n * n],
        }
    }

    // Integrate above the still-water reference to resolve small mass changes.
    fn excess_kg(&self) -> f64 {
        self.cells.iter().map(|c| c[0] - DEPTH).sum::<f64>() * self.dx * self.dx * DENSITY
    }

    fn tick(&mut self) -> Option<()> {
        let mut remaining = TICK;
        while remaining > 0.0 {
            let mut speed = 0.0_f64;
            for &[h, hu, hv] in &self.cells {
                if h <= 0.0 || !h.is_finite() || !hu.is_finite() || !hv.is_finite() {
                    return None;
                }
                speed = speed.max(hu.abs().max(hv.abs()) / h + (G * h).sqrt());
            }
            // Bound the sum of the two directional Courant numbers by 0.9.
            let dt = remaining.min(0.45 * self.dx / speed);
            if remaining - dt == remaining {
                return None;
            }
            self.next.copy_from_slice(&self.cells);
            for j in 0..self.n {
                for i in 0..self.n {
                    let k = j * self.n + i;
                    self.face(k, i, 1, 1, dt / self.dx);
                    self.face(k, j, self.n, 2, dt / self.dx);
                }
            }
            std::mem::swap(&mut self.cells, &mut self.next);
            remaining -= dt;
        }
        Some(())
    }

    // Visit each interior face once. A mirrored ghost cell reverses only
    // normal discharge, giving exactly zero mass flux at either wall.
    fn face(&mut self, k: usize, pos: usize, offset: usize, normal: usize, scale: f64) {
        let a = self.cells[k];
        let mut mirror = a;
        mirror[normal] = -a[normal];
        if pos == 0 {
            let f = flux(mirror, a, normal);
            self.next[k][normal] += scale * f[normal];
        }
        if pos + 1 == self.n {
            let f = flux(a, mirror, normal);
            self.next[k][normal] -= scale * f[normal];
        } else {
            let f = flux(a, self.cells[k + offset], normal);
            for (q, value) in f.into_iter().enumerate() {
                let transfer = scale * value;
                self.next[k][q] -= transfer;
                self.next[k + offset][q] += transfer;
            }
        }
    }

    fn append(&self, out: &mut Vec<f64>) {
        for (k, cell) in self.cells.iter().enumerate() {
            out.extend_from_slice(&[
                coordinate(k % self.n, self.dx),
                coordinate(k / self.n, self.dx),
                cell[0],
            ]);
        }
    }
}

// Rusanov flux for the nonlinear shallow-water equations, normal = 1 (X) or 2 (Y).
fn flux(a: Cell, b: Cell, normal: usize) -> Cell {
    let u = a[normal] / a[0];
    let v = b[normal] / b[0];
    let speed = (u.abs() + (G * a[0]).sqrt()).max(v.abs() + (G * b[0]).sqrt());
    let mut f = [0.0; 3];
    f[0] = 0.5 * (a[normal] + b[normal] - speed * (b[0] - a[0]));
    for q in 1..3 {
        f[q] = 0.5 * (u * a[q] + v * b[q] - speed * (b[q] - a[q]));
    }
    f[normal] += 0.25 * G * (a[0] * a[0] + b[0] * b[0]);
    f
}

/// Simulate a central Gaussian bump (continuous peak in metres, sigma 1.2 m)
/// released from rest. Each tick lasts 1/60 s, with adaptive internal substeps.
/// Walls are at ±6 m on both axes. Vertices sample cell centres half a cell
/// inside the walls, spaced 12/n m apart. Z is surface height above the bed
/// at zero, with still water at 1 m.
///
/// Each frame holds n*n XYZ triples, increasing Y rows with X varying fastest.
/// Emit tick zero, positive stride multiples, and the final tick exactly once.
/// Returns None for invalid inputs, failed numerical checks or output allocation.
pub fn simulate(n: usize, steps: usize, stride: usize, amplitude: f64) -> Option<Vec<f64>> {
    if !(8..=64).contains(&n)
        || !(1..=600).contains(&steps)
        || !(1..=600).contains(&stride)
        || !(0.01..=0.5).contains(&amplitude)
    {
        return None;
    }
    let mut pond = Pond::new(n, amplitude);
    let added = pond.excess_kg();
    let mut out = Vec::new();
    out.try_reserve_exact((1 + steps.div_ceil(stride)) * n * n * 3)
        .ok()?;
    pond.append(&mut out);
    for tick in 1..=steps {
        pond.tick()?;
        if tick % stride == 0 || tick == steps {
            let drift = (pond.excess_kg() - added).abs();
            if !drift.is_finite() || drift > added * 1e-9 {
                return None;
            }
            pond.append(&mut out);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_parameters() {
        for args in [
            (7, 1, 1),
            (65, 1, 1),
            (8, 0, 1),
            (8, 601, 1),
            (8, 1, 0),
            (8, 1, 601),
        ] {
            assert!(simulate(args.0, args.1, args.2, 0.1).is_none());
        }
        for a in [0.009, 0.501, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(simulate(8, 1, 1, a).is_none());
        }
    }

    #[test]
    fn frame_order_and_sampling() {
        let full = simulate(9, 6, 1, 0.25).unwrap();
        let size = 9 * 9 * 3;
        assert_eq!(full.len(), 7 * size);
        for (stride, ticks) in [(3, vec![0, 3, 6]), (4, vec![0, 4, 6]), (600, vec![0, 6])] {
            let sampled = simulate(9, 6, stride, 0.25).unwrap();
            assert_eq!(sampled.len(), ticks.len() * size);
            for (frame, t) in sampled.chunks_exact(size).zip(ticks) {
                assert_eq!(frame, &full[t * size..(t + 1) * size]);
            }
        }
        for (k, p) in full[..size].chunks_exact(3).enumerate() {
            assert!((p[0] - (k % 9) as f64 * 4.0 / 3.0 + 16.0 / 3.0).abs() < 1e-12);
            assert!((p[1] - (k / 9) as f64 * 4.0 / 3.0 + 16.0 / 3.0).abs() < 1e-12);
        }
        assert_eq!(full[40 * 3 + 2], 1.25);
        assert!(full[size + 40 * 3 + 2] < 1.25);
        assert!(full[size + 2] > full[2]);
    }

    #[test]
    fn lake_at_rest_and_reflecting_walls() {
        let mut pond = Pond::new(8, 0.0);
        pond.tick().unwrap();
        assert!(pond.cells.iter().all(|&c| c == [DEPTH, 0.0, 0.0]));
        for axis in [1, 2] {
            let a = [1.3, 0.2, -0.3];
            let mut b = a;
            b[axis] *= -1.0;
            let f = flux(a, b, axis);
            assert_eq!(f[0], 0.0);
            assert_eq!(f[3 - axis], 0.0);
            assert!(f[axis] > 0.0);
        }
    }

    #[test]
    fn long_runs_conserve_added_mass_and_stay_wet() {
        for n in [8, 64] {
            for amplitude in [0.01, 0.5] {
                let data = simulate(n, 600, 10, amplitude).unwrap();
                let mut initial = 0.0;
                let mut worst = 0.0_f64;
                for (i, frame) in data.chunks_exact(3 * n * n).enumerate() {
                    let mut kg = 0.0;
                    for p in frame.chunks_exact(3) {
                        assert!((0.4..1.6).contains(&p[2]));
                        kg += (p[2] - DEPTH) * DENSITY * (SIDE / n as f64).powi(2);
                    }
                    if i == 0 {
                        initial = kg;
                    }
                    worst = worst.max((kg - initial).abs());
                }
                eprintln!("n={n} amplitude={amplitude} added={initial:.6} kg max sampled drift={worst:.3e} kg");
                assert!(initial > 0.0 && worst < initial * 1e-10);
            }
        }
    }
}
