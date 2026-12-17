//! Use the same scheduler and fixed-first sweep as the native and wasm hosts.
//! Translating pairs are resolved on each page. Merge rotating candidates
//! in fixed-first order so a tie always picks the same solver interval.
use super::{arc, Shape, World};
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
        for b in self.bodies.iter().filter(|b| b.body.ccd && b.enabled) {
            p[3] += 1.;
            let at = p.len();
            p.resize(at + schedule::BODY, 0.);
            p[at..at + PROPS].copy_from_slice(&b.props);
            let s = &mut p[at + PROPS..];
            let [x, y, z] = b.body.half;
            s[0] = match b.body.shape {
                Shape::Sphere => b.radius,
                Shape::Cylinder => x.max(y).min(z),
                Shape::Box => x.min(y).min(z),
            };
            if b.radius == 0. {
                s[1] = b.bound
            }
            s[2..5].copy_from_slice(&b.acceleration);
            s[9..12].copy_from_slice(&b.moment);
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
                scale(b.acceleration, 0.5 * h * h)
            } else {
                [0.; 3]
            };
            body.pose(row);
            row[10..13].copy_from_slice(&travel);
            row[13..16].copy_from_slice(&fall);
            row[16] = b.radius;
            row[17] = i as f64;
            row[18] = b.active_groups() as f64;
            let bounds = arc::Bounds::new(b, h, fall, self.entry);
            self.bounds[i] = bounds;
            let mut flags = if body.ccd { sweep::CCD } else { 0 };
            if body.shape == Shape::Cylinder {
                flags |= sweep::CYLINDER
            }
            if bounds.speed > 0. {
                flags |= sweep::ARC
            }
            let mut bound = b.bound;
            if let Some(mesh) = self.surfaces.get(&i) {
                flags |= sweep::MESH;
                bound = mesh.bound;
            }
            row[19] = flags as f64;
            row[20] = bound + length(travel) + length(fall);
        }
        let output = 7 + n * sweep::STRIDE;
        let mut best = (1., usize::MAX);
        loop {
            let count = sweep::run(p);
            if count < 0 {
                return Err("Continuous sweep failed. Reduce dt or increase substeps.");
            }
            if p[6] != -1. {
                let key = if p[6] < 0. { -2. - p[6] } else { p[6] } as usize;
                if (p[5], key) < best {
                    best = (p[5], key)
                }
            }
            for &raw in &p[output..output + count as usize] {
                let key = raw as usize;
                let (i, j) = (key / n, key % n);
                let hit = if let Some(mesh) = self.surfaces.get(&j) {
                    mesh.entry(&self.bodies[i], &self.bodies[j], h, self.bounds[i].speed)?
                } else {
                    arc::entry(
                        &self.bodies[i],
                        &self.bodies[j],
                        self.bounds[i],
                        self.bounds[j],
                        h,
                        self.entry,
                    )?
                };
                if let Some(t) = hit {
                    if (t, key) < best {
                        best = (t, key)
                    }
                }
            }
            if p[4] == 0. {
                break;
            }
        }
        let (fraction, key) = best;
        if key != usize::MAX {
            self.command(1., fraction)?;
            if self.grid[13] < self.grid[11] {
                let a = self.bodies[key / n].body.shape;
                let b = self.bodies[key % n].body.shape;
                if [a, b].contains(&Shape::Sphere) {
                    self.stats.sphere_splits += 1
                } else if [a, b].contains(&Shape::Cylinder) {
                    self.stats.cylinder_splits += 1
                } else {
                    self.stats.box_splits += 1
                }
            }
        }
        Ok(())
    }
}
