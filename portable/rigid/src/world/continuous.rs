//! Use the same scheduler and fixed-first sweep as the native and wasm hosts.
//! A sphere's spin cannot alter its swept surface. Rotating polyhedra need
//! separate arc queries and must never be treated as translating proxies.
use super::{Shape, World};
use crate::{
    crossing::world as sweep,
    geometry::{length, scale},
    motion::{schedule, PROPS},
};

impl World {
    pub(super) fn schedule(&mut self, h: f64) -> Result<(), &'static str> {
        let p = &mut self.grid;
        p.clear();
        p.resize(schedule::HEADER, 0.);
        p[0] = h;
        p[2] = 1.;
        for b in self.bodies.iter().filter(|b| b.body.ccd) {
            p[3] += 1.;
            let at = p.len();
            p.resize(at + schedule::BODY, 0.);
            p[at..at + PROPS].copy_from_slice(&b.props);
            let s = &mut p[at + PROPS..];
            s[0] = b.radius;
            s[2..5].copy_from_slice(&self.gravity);
            s[5..9].copy_from_slice(&b.body.orientation);
            s[12..15].copy_from_slice(&b.body.velocity);
            s[15..18].copy_from_slice(&b.body.spin);
        }
        self.command(0., 1.)
    }
    pub(super) fn command(&mut self, mode: f64, fraction: f64) -> Result<(), &'static str> {
        self.grid[7] = mode;
        self.grid[8] = fraction;
        match schedule::run_v3(&mut self.grid) {
            0 => Ok(()),
            -2 => Err("Continuous motion exceeds 512 subdivisions. Reduce dt or speed."),
            _ => Err("Invalid rigid schedule"),
        }
    }
    pub(super) fn split(&mut self) -> Result<(), &'static str> {
        let h = self.grid[14];
        let n = self.bodies.len();
        if n < 2 {
            return Ok(());
        }
        let p = &mut self.sweep;
        p.resize(7 + n * sweep::STRIDE + 32 * (n - self.fixed), 0.);
        p[..7].fill(0.);
        p[0] = self.fixed as f64;
        p[1] = n as f64;
        p[2] = self.entry as u8 as f64;
        for (i, (b, row)) in self
            .bodies
            .iter()
            .zip(p[7..].chunks_exact_mut(sweep::STRIDE))
            .enumerate()
        {
            let body = &b.body;
            let travel = scale(body.velocity, h);
            let fall = if body.mass.is_some() {
                scale(self.gravity, 0.5 * h * h)
            } else {
                [0.; 3]
            };
            row[..3].copy_from_slice(&body.position);
            row[3..7].copy_from_slice(&body.orientation);
            row[7..10].copy_from_slice(&body.half);
            row[10..13].copy_from_slice(&travel);
            row[13..16].copy_from_slice(&fall);
            row[16] = b.radius;
            row[17] = i as f64;
            row[18] = 65537.;
            row[19] = if body.ccd {
                sweep::CCD
            } else if body.shape == Shape::Cylinder {
                sweep::CYLINDER
            } else {
                0
            } as f64;
            row[20] = b.bound + length(travel) + length(fall);
        }
        if sweep::run(p) != 0 || p[4] != 0. {
            return Err("Continuous sweep failed. Reduce dt or increase substeps.");
        }
        if p[6] != -1. {
            let fraction = p[5];
            self.command(1., fraction)?;
            if self.grid[13] < self.grid[11] {
                self.stats.sphere_splits += 1;
            }
        }
        Ok(())
    }
}
