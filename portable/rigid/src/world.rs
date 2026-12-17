//! Primitive worlds for hosts that own no solver state. Collision
//! pages, frame preparation, island recovery and rolling use the same kernels
//! as the addon. Body indices stay stable for the lifetime of a world.
mod arc;
mod mesh;
pub mod ray;
mod sensors;
pub mod vehicle;
mod walking;
pub use sensors::Sensors;
pub use walking::platform::{PlatformPath, PlatformPose};
mod continuous;
mod impact;
pub use impact::Impact;
pub(crate) mod impulse;
pub(crate) mod packet;
use crate::{
    contact_frame::{self, AXIS, BODY, HEADER, POLICY, RECORD as FRAME_ROW},
    contacts::{self, MATERIAL, RECORD, STRIDE},
    geometry::{add, cross, length, rotate, scale, sub, vec3, Q, V},
    motion, relax,
};

use std::collections::BTreeMap;

#[derive(Clone, Copy, PartialEq)]
#[repr(u8)]
pub enum Shape {
    Box,
    Sphere,
    Cylinder,
}

#[derive(Clone, Copy)]
pub struct Body {
    pub shape: Shape,
    pub ccd: bool,
    pub half: V,
    pub position: V,
    pub orientation: Q,
    pub velocity: V,
    pub spin: V,
    /// None denotes a fixed body.
    pub mass: Option<f64>,
    pub friction: f64,
    pub restitution: f64,
}
impl Body {
    /// World-space directions of the three local body axes.
    pub fn axes(&self) -> [V; 3] {
        [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]].map(|axis| rotate(self.orientation, axis))
    }

    fn pose(&self, row: &mut [f64]) {
        row[..3].copy_from_slice(&self.position);
        row[3..7].copy_from_slice(&self.orientation);
        row[7..10].copy_from_slice(&self.half);
    }
}
#[derive(Clone)]
struct Rigid {
    body: Body,
    props: [f64; 22],
    inverse: f64,
    groups: u32,
    sensor: bool,
    enabled: bool,
    acceleration: V,
    moment: V,
    constrained: bool,
    pushed: bool,
    radius: f64,
    bound: f64,
    travel: V,
    // A walker resolves its pose by casting before rigid drift. Contacts
    // still see the motor speed, including when a crate blocks the cast.
    walker_drive: Option<V>,
    motor: Option<walking::Motor>,
    supported: bool,
    hits: usize,
    rolling: Option<[f64; 11]>,
}
impl Rigid {
    fn new(body: Body) -> Result<Self, &'static str> {
        let [x, y, z] = body.half;
        let inv = body.mass.map_or(0., |m| 1. / m);
        let q2: f64 = body.orientation.iter().map(|x| x * x).sum();
        if body.half.iter().any(|&x| !(x > 0. && x.is_finite()))
            || !body
                .position
                .iter()
                .chain(&body.velocity)
                .chain(&body.spin)
                .all(|x| x.is_finite())
            || !((q2 - 1.).abs() < 1e-6
                && body.friction >= 0.
                && body.friction.is_finite()
                && (0. ..=1.).contains(&body.restitution))
            || body.mass.is_some_and(|_| inv <= 0. || !inv.is_finite())
            || (body.mass.is_none() && (body.velocity != [0.; 3] || body.spin != [0.; 3]))
        {
            return Err("Invalid primitive rigid body");
        }
        let mut props = [0.; 22];
        let r = x.max(y);
        let (radius, bound, moments) = match body.shape {
            Shape::Sphere => {
                props[0] = 1.;
                let r = r.max(z);
                (r, r, [2.5 * inv / (r * r); 3])
            }
            Shape::Box => (
                0.,
                length(body.half),
                [
                    3. * inv / (y * y + z * z),
                    3. * inv / (x * x + z * z),
                    3. * inv / (x * x + y * y),
                ],
            ),
            Shape::Cylinder => {
                let t = 12. * inv / (3. * r * r + 4. * z * z);
                (0., r.hypot(z), [t, t, 2. * inv / (r * r)])
            }
        };
        if !bound.is_finite()
            || moments
                .iter()
                .any(|&m| !m.is_finite() || (inv > 0. && m <= 0.))
        {
            return Err("Invalid body inertia");
        }
        props[4..7].copy_from_slice(&moments);
        Ok(Self {
            body,
            props,
            inverse: inv,
            groups: 65537,
            sensor: false,
            enabled: true,
            acceleration: [0.; 3],
            moment: [0.; 3],
            constrained: false,
            pushed: false,
            radius,
            bound,
            travel: [0.; 3],
            walker_drive: None,
            motor: None,
            supported: false,
            hits: 0,
            rolling: None,
        })
    }
    fn advance(&mut self, h: f64) {
        let b = &mut self.body;
        if self.inverse == 0. {
            self.travel = scale(b.velocity, h);
            b.position = add(b.position, self.travel, 1.);
            if b.spin != [0.; 3] {
                b.orientation = motion::normalize(motion::turn(b.orientation, b.spin, h));
            }
            return;
        }
        let mut s = [0.; 26];
        s[0] = 1.;
        s[1..4].copy_from_slice(&b.position);
        s[4..7].copy_from_slice(&b.velocity);
        s[7..10].copy_from_slice(&b.spin);
        s[10..14].copy_from_slice(&b.orientation);
        s[14..17].copy_from_slice(&self.acceleration);
        s[17..20].copy_from_slice(&self.moment);
        motion::step(&self.props, &mut s, h);
        b.position = vec3(&s[1..]);
        b.velocity = vec3(&s[4..]);
        b.spin = vec3(&s[7..]);
        b.orientation.copy_from_slice(&s[10..14]);
        self.travel = vec3(&s[20..]);
        self.hits = 0;
        self.supported = false;
        self.rolling = None;
    }
    fn allows_pair(&self, other: &Self) -> bool {
        self.enabled
            && other.enabled
            && (self.groups >> 16) & other.groups != 0
            && (other.groups >> 16) & self.groups != 0
    }
    fn active_groups(&self) -> u32 {
        if self.enabled && !self.sensor {
            self.groups
        } else {
            0
        }
    }
    fn collider(&self, p: &mut [f64], i: usize, cutoff: f64) {
        let b = &self.body;
        b.pose(p);
        p[10] = b.shape as u8 as f64;
        p[11] = i as f64;
        p[12] = self.active_groups() as f64;
        p[13] = self.inverse;
        p[14..17].copy_from_slice(&self.travel);
        p[17..].copy_from_slice(&[
            cutoff,
            b.restitution,
            self.radius,
            i as f64,
            b.friction,
            self.bound,
        ]);
    }
    fn contact_inverse(&self) -> f64 {
        self.motor.map_or(self.inverse, |m| m.inverse)
    }
    fn contact_velocity(&self) -> V {
        self.walker_drive.unwrap_or(self.body.velocity)
    }
    fn endpoint(&self, p: &mut [f64]) {
        p[..22].copy_from_slice(&self.props);
        p[22] = self.contact_inverse();
        p[23..27].copy_from_slice(&self.body.orientation);
        p[27..30].copy_from_slice(&self.body.position);
        p[30] = self.radius;
        p[31..34].copy_from_slice(&self.contact_velocity());
        p[34..37].copy_from_slice(&self.body.spin);
    }
    fn finish(&mut self, h: f64, g: V) -> Result<(), &'static str> {
        let b = &mut self.body;
        if let Some(pre) = self.rolling.filter(|_| self.hits == 1) {
            let mut p = [0.; 29];
            p[..2].copy_from_slice(&[h, 1.]);
            p[2..12].copy_from_slice(&pre[..10]);
            p[28] = pre[10];
            p[12..15].copy_from_slice(&b.velocity);
            p[15..18].copy_from_slice(&b.spin);
            p[18..21].copy_from_slice(&g);
            p[21..24].copy_from_slice(&b.position);
            p[24..28].copy_from_slice(&b.orientation);
            if motion::rolling::run(&mut p) != 1 {
                return Err("Rolling correction failed");
            }
            b.position = vec3(&p[21..]);
            b.orientation.copy_from_slice(&p[24..28]);
        }
        if self.supported && length(b.velocity) + length(b.spin) * length(b.half) < 1e-8 {
            b.velocity = [0.; 3];
            b.spin = [0.; 3];
        }
        if !b
            .position
            .iter()
            .chain(&b.orientation)
            .chain(&b.velocity)
            .chain(&b.spin)
            .all(|v| v.is_finite())
        {
            return Err("Nonfinite rigid state");
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct Diagnostics {
    pub direct: usize,
    pub sweeps: usize,
    pub checks: usize,
    pub narrow: usize,
    pub normal_peak: usize,
    pub friction_peak: usize,
    pub passes: usize,
    pub sphere_splits: usize,
    pub box_splits: usize,
    pub cylinder_splits: usize,
    pub substeps: usize,
    pub limit_hits: usize,
    pub normal_blocks: usize,
    pub friction_blocks: usize,
    pub budget_hits: usize,
}

pub struct World {
    bodies: Vec<Rigid>,
    fixed: usize,
    gravity: V,
    loaded: bool,
    angular: bool,
    continuous: bool,
    entry: bool,
    grid: Vec<f64>,
    sweep: Vec<f64>,
    bounds: Vec<arc::Bounds>,
    touched: Vec<f64>,
    collision: Vec<f64>,
    solve: Vec<f64>,
    observing: bool,
    observed: Vec<impact::Contact>,
    ids: Vec<usize>,
    members: Vec<usize>,
    seen: Vec<f64>,
    resting: Vec<(usize, f64)>,
    // Interval-only addon worlds never allocate spawn storage.
    spawns: BTreeMap<usize, Body>,
    pending_walk: Vec<(usize, V)>,
    surfaces: BTreeMap<usize, mesh::Surface>,
    pub stats: Diagnostics,
}

#[derive(Default, Clone, Copy)]
pub struct Load {
    pub force: V,
    pub moment: V,
}
pub enum Point {
    Local(V),
    World(V),
}
impl Load {
    /// Accumulate in kg mm / s², using the pose at the authored tick boundary.
    pub fn add_force(&mut self, body: &Body, newtons: V, local: bool, point: Option<Point>) {
        let mut force = scale(newtons, 1000.);
        if local {
            force = rotate(body.orientation, force)
        }
        self.force = add(self.force, force, 1.);
        if let Some(point) = point {
            let offset = match point {
                Point::Local(v) => rotate(body.orientation, v),
                Point::World(v) => sub(v, body.position),
            };
            self.moment = add(self.moment, cross(offset, force), 1.);
        }
    }
}

impl World {
    /// Replace all world-space loads. They persist across adaptive subdivisions
    /// until replaced at the next tick. An empty slice restores free motion.
    pub fn set_loads(&mut self, loads: &[Load]) -> Result<(), &'static str> {
        if !loads.is_empty() && loads.len() != self.bodies.len() {
            return Err("Expected one load per body");
        }
        for (i, b) in self.bodies.iter().enumerate() {
            let l = loads.get(i).copied().unwrap_or_default();
            if (i < self.fixed && (l.force != [0.; 3] || l.moment != [0.; 3]))
                || !length(add(self.gravity, l.force, b.inverse)).is_finite()
                || !length(l.moment).is_finite()
            {
                return Err("Invalid load on rigid body");
            }
        }
        self.loaded = !loads.is_empty();
        for (i, b) in self.bodies.iter_mut().enumerate().skip(self.fixed) {
            let l = loads.get(i).copied().unwrap_or_default();
            b.acceleration = add(self.gravity, l.force, b.inverse);
            b.moment = l.moment;
        }
        Ok(())
    }
    /// Disable motion and contact participation without losing the current
    /// pose, velocities, or authored layer mask. No elapsed time is replayed.
    pub fn set_enabled(&mut self, index: usize, enabled: bool) -> Result<(), &'static str> {
        let b = self.bodies.get_mut(index).ok_or("Missing rigid body")?;
        if b.enabled != enabled {
            b.enabled = enabled;
            self.clear_contacts(index);
        }
        Ok(())
    }
    pub fn is_enabled(&self, index: usize) -> bool {
        self.bodies.get(index).is_some_and(|b| b.enabled)
    }
    pub fn allows_pair(&self, a: usize, b: usize) -> bool {
        a != b
            && self
                .bodies
                .get(a)
                .zip(self.bodies.get(b))
                .is_some_and(|(x, y)| x.allows_pair(y))
    }
    /// Update membership and accepted layers without changing pose or velocity.
    /// The next step checks both bodies' masks, including continuous contacts.
    pub fn set_collision_groups(
        &mut self,
        index: usize,
        membership: u16,
        mask: u16,
    ) -> Result<(), &'static str> {
        let body = self.bodies.get_mut(index).ok_or("Missing rigid body")?;
        body.groups = (u32::from(membership) << 16) | u32::from(mask);
        Ok(())
    }
    /// Constrain spin to one world axis (0..2), or lock it entirely (3).
    pub fn restrict_rotation(&mut self, index: usize, axis: usize) -> Result<(), &'static str> {
        let b = self.bodies.get_mut(index).ok_or("Missing rigid body")?;
        if b.inverse == 0.
            || axis > 3
            || b.body
                .spin
                .iter()
                .enumerate()
                .any(|(i, &v)| i != axis && v != 0.)
        {
            return Err("Invalid rotation axis or initial angular velocity");
        }
        b.constrained = true;
        b.props[0] = if axis == 3 {
            3.
        } else if b.radius > 0. {
            1.
        } else {
            0.
        };
        b.props[1..4].fill(0.);
        if axis < 3 {
            b.props[1 + axis] = 1.
        }
        Ok(())
    }

    /// Fixed bodies first, then moving bodies. Pair order affects projected impulses.
    pub fn new(input: Vec<Body>, gravity: V) -> Result<Self, &'static str> {
        Self::with_timing(input, gravity, false)
    }
    pub fn with_timing(input: Vec<Body>, gravity: V, entry: bool) -> Result<Self, &'static str> {
        Self::with_walkers(input, gravity, entry, &[])
    }
    pub fn with_walkers(
        input: Vec<Body>,
        gravity: V,
        entry: bool,
        walkers: &[usize],
    ) -> Result<Self, &'static str> {
        let n = input.len();
        let fixed = input.iter().take_while(|b| b.mass.is_none()).count();
        if n > 256
            || (fixed == n && walkers.is_empty())
            || walkers.iter().any(|&i| i >= fixed)
            || input[fixed..].iter().any(|b| b.mass.is_none())
            || !length(gravity).is_finite()
        {
            return Err(
                "Expected up to 256 bodies, fixed first, with a dynamic body or registered walker",
            );
        }
        let angular = input[fixed..].iter().any(|b| b.shape != Shape::Sphere);
        let continuous = input.iter().any(|b| b.ccd);
        if input[..fixed].iter().any(|b| b.ccd) {
            return Err("CCD belongs on dynamic bodies");
        }
        let spawns = walkers.iter().map(|&i| (i, input[i])).collect();
        let mut bodies: Vec<Rigid> = input
            .into_iter()
            .map(Rigid::new)
            .collect::<Result<_, _>>()?;
        for b in &mut bodies[fixed..] {
            b.acceleration = gravity;
        }
        Ok(Self {
            bodies,
            fixed,
            gravity,
            loaded: false,
            angular,
            continuous,
            entry,
            grid: vec![],
            sweep: vec![],
            bounds: vec![arc::Bounds::default(); n],
            touched: vec![],
            collision: vec![],
            solve: vec![],
            observing: false,
            observed: vec![],
            ids: vec![0; n],
            members: vec![],
            seen: vec![],
            resting: vec![],
            spawns,
            pending_walk: Vec::new(),
            surfaces: BTreeMap::new(),
            stats: Diagnostics::default(),
        })
    }
    /// Register a dynamic reset target at startup. The first snapshot wins.
    pub fn remember_spawn(&mut self, index: usize) -> Result<(), &'static str> {
        let b = self
            .bodies
            .get(index)
            .filter(|b| b.inverse > 0.)
            .ok_or("Spawn requires a dynamic body")?;
        self.spawns.entry(index).or_insert(b.body);
        Ok(())
    }

    /// Restore the registered pose and velocities, keeping rotation constraints,
    /// collision groups and the loads set for this tick.
    pub fn reset_body(&mut self, index: usize) -> Result<(), &'static str> {
        let spawn = self.spawns.get(&index).ok_or("Missing rigid body spawn")?;
        self.bodies[index].body = *spawn;
        self.clear_contacts(index);
        Ok(())
    }
    fn clear_contacts(&mut self, index: usize) {
        let n = self.bodies.len();
        let b = &mut self.bodies[index];
        self.pending_walk.retain(|&(id, _)| id != index);
        b.walker_drive = None;
        if let Some(m) = &mut b.motor {
            m.velocity = [0.; 3];
        }
        b.travel = [0.; 3];
        b.hits = 0;
        b.supported = false;
        b.rolling = None;
        b.pushed = false;

        let unrelated = |key: usize| key / n != index && key % n != index;
        self.resting.retain(|&(key, _)| unrelated(key));
        self.seen.retain(|&key| unrelated(key as usize));
        self.touched.retain(|&key| unrelated(key as usize));
    }

    pub fn body(&self, index: usize) -> Option<&Body> {
        self.bodies.get(index).map(|b| &b.body)
    }
    pub fn has_dynamics(&self) -> bool {
        self.fixed < self.bodies.len()
    }
    pub fn bodies(&self) -> impl Iterator<Item = &Body> {
        self.bodies.iter().map(|r| &r.body)
    }
    pub fn contacts(&self) -> impl Iterator<Item = (usize, usize)> + '_ {
        let n = self.bodies.len();
        (if self.continuous || !self.touched.is_empty() {
            &self.touched
        } else {
            &self.seen
        })
        .iter()
        .map(move |&key| (key as usize / n, key as usize % n))
    }
    fn constrain(&mut self, i: usize, j: usize, event: &[f64], h: f64) -> Result<(), &'static str> {
        let count = event[2] as usize;
        let mu = event[MATERIAL];
        // Preserve the final interval's inelastic face contacts for a
        // possible scripted push before the next step.
        if count >= 3 && self.bodies[j].inverse > 0. && event[MATERIAL + 2] == 0. {
            self.resting.push((i * self.bodies.len() + j, mu));
        }
        let mut packet = [0.; POLICY + HEADER + (3 + FRAME_ROW + 2) * 16];
        let (policy, frame) = packet.split_at_mut(POLICY);
        policy[1] = count as f64;
        policy[4] = h;
        policy[5] = event[MATERIAL + 1];
        policy[6] = event[7];
        frame[1..4].copy_from_slice(&event[4..7]);
        for (side, k) in [i, j].into_iter().enumerate() {
            let b = &mut self.bodies[k];
            b.hits += 1;
            b.supported |= count >= 3 && b.radius == 0. && b.inverse > 0.;
            if self.ids[k] == 0 {
                self.members.push(k);
                self.ids[k] = self.members.len();
            }
            policy[2 + side] = b.body.restitution;
            policy[8 + side * 3..11 + side * 3].copy_from_slice(&b.travel);
            b.endpoint(&mut frame[4 + BODY * side..4 + BODY * (side + 1)]);
        }
        let b = &self.bodies[j];
        if b.contact_inverse() == 0.
            && b.contact_velocity() == [0.; 3]
            && b.body.spin == [0.; 3]
            && b.body.shape == Shape::Box
            && !self.surfaces.contains_key(&j)
            && !self.bodies[i].constrained
        {
            policy[20] = match self.bodies[i].body.shape {
                Shape::Sphere if mu > 0. && self.bodies[i].moment == [0.; 3] => 1.,
                Shape::Cylinder => 2.,
                _ => 0.,
            };
            policy[21..25].copy_from_slice(&b.body.orientation);
        }
        frame[HEADER..HEADER + 3 * count].copy_from_slice(&event[8..8 + 3 * count]);
        if contact_frame::run_v2(&mut packet) != 0 {
            return Err("Invalid contact frame");
        }
        if packet[26] == 1. {
            let a = &mut self.bodies[i];
            let mut pre = [0.; 11];
            if self.entry {
                pre[10] = mu;
            }
            pre[0] = if self.entry
                && mu > 0.
                && a.body.shape == Shape::Cylinder
                && a.moment == [0.; 3]
            {
                -a.body.half[0].max(a.body.half[1])
            } else {
                a.radius
            };
            pre[1..4].copy_from_slice(&event[4..7]);
            pre[4..7].copy_from_slice(&a.body.velocity);
            pre[7..10].copy_from_slice(&a.body.spin);
            a.rolling = Some(pre);
        }
        let rows = &packet[POLICY + HEADER + count * 3..];
        for k in 0..count {
            if self.solve.len() >= 5 + 66 * crate::LIMIT {
                return Err("Contact limit exceeded");
            }
            let src = &rows[k * FRAME_ROW..];
            if self.observing {
                self.observed.push(impact::Contact {
                    point: vec3(&event[8 + 3 * k..]),
                    approach: src[49],
                    count,
                });
            }
            let mut row = [0.; 66];
            for (dst, axis) in row.chunks_exact_mut(22).zip(src.chunks_exact(AXIS)) {
                dst[..4].copy_from_slice(&[
                    self.ids[i] as f64,
                    self.ids[j] as f64,
                    self.bodies[i].contact_inverse(),
                    self.bodies[j].contact_inverse(),
                ]);
                dst[4..19].copy_from_slice(&axis[..15]);
            }
            row[19] = src[15];
            row[20] = mu;
            row[21] = rows[count * FRAME_ROW + 2 * k];
            row[41] = src[48];
            self.solve.extend(row);
        }
        Ok(())
    }
    /// Advance one authored substep, including all adaptive collision intervals.
    pub fn step(&mut self, h: f64) -> Result<(), &'static str> {
        self.step_observed(h, |_, _| Ok(()))
    }
    /// Observe each accepted interval at its normalized endpoint.
    pub fn step_observed(
        &mut self,
        h: f64,
        observe: impl FnMut(&Self, f64) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        self.step_reporting(h, observe, None)
    }
    /// Stream impulses in solve order. Subdivision zero is a pre-drift push.
    pub fn step_reporting(
        &mut self,
        h: f64,
        mut observe: impl FnMut(&Self, f64) -> Result<(), &'static str>,
        mut impacts: Option<&mut dyn FnMut(Impact)>,
    ) -> Result<(), &'static str> {
        self.observing = impacts.is_some();
        self.observed.clear();
        if !(h.is_finite() && h > 0.) {
            return Err("Invalid time interval");
        }
        self.touched.clear();
        if self.fixed == self.bodies.len() {
            self.stats.substeps += 1;
            return observe(self, 1.);
        }
        self.transmit(h)?;
        if let Some(send) = impacts.as_mut() {
            self.report_impacts(0, 0., send);
        }
        if !self.continuous {
            self.integrate(h, h)?;
            self.pending_walk.clear();
            if !self.touched.is_empty() {
                self.touched.extend_from_slice(&self.seen);
                self.touched.sort_unstable_by(f64::total_cmp);
                self.touched.dedup();
            }
            if let Some(send) = impacts.as_mut() {
                self.report_impacts(1, 1., send);
            }
            return observe(self, 1.);
        }
        self.schedule(h)?;
        loop {
            self.split()?;
            self.integrate(self.grid[14], h)?;
            self.touched.extend_from_slice(&self.seen);
            if let Some(send) = impacts.as_mut() {
                self.report_impacts(self.grid[12] as usize, self.grid[15], send);
            }
            observe(self, self.grid[15])?;
            if self.grid[13] == self.grid[5] {
                break;
            }
            self.command(2., 1.)?;
        }
        self.pending_walk.clear();
        self.touched.sort_unstable_by(f64::total_cmp);
        self.touched.dedup();
        Ok(())
    }
    fn integrate(&mut self, h: f64, dt: f64) -> Result<(), &'static str> {
        let n = self.bodies.len();
        let fixed = self.fixed;
        self.stats.substeps += 1;
        for b in &mut self.bodies {
            if b.enabled {
                b.advance(h);
            }
        }
        self.follow_loads(h / dt)?;
        self.reset_constraints();
        self.seen.clear();
        self.resting.clear();
        let g = length(self.gravity);
        let base = contacts::HEADER + STRIDE * n + contacts::sweep_capacity(n, fixed);
        self.collision.resize(base, 0.);
        self.collision[..contacts::HEADER].fill(0.);
        self.collision[..5].copy_from_slice(&[fixed as f64, n as f64, 0., 0.5 * g * dt * dt, h]);
        for (i, b) in self.bodies.iter().enumerate() {
            b.collider(
                &mut self.collision
                    [contacts::HEADER + i * STRIDE..contacts::HEADER + (i + 1) * STRIDE],
                i,
                if b.inverse > 0. {
                    2. * length(b.acceleration) * h
                } else if self.loaded {
                    0.
                } else {
                    2. * g * h
                },
            );
        }
        for (&id, surface) in &self.surfaces {
            let row = &mut self.collision[contacts::HEADER + id * STRIDE..];
            row[10] = contacts::MESH;
            row[22] = surface.bound;
        }
        for _ in 0..if self.angular { 24 } else { 6 } {
            let mut penetration = false;
            let output = base + self.seen.len();
            self.collision.resize(output + 64 * RECORD, 0.);
            self.collision[5] = -1.;
            self.collision[9] = self.seen.len() as f64;
            self.collision[base..output].copy_from_slice(&self.seen);
            loop {
                let first_page = self.collision[5] < 0.;
                let count = contacts::run(&mut self.collision);
                if first_page {
                    if self.collision[6] < 0. {
                        self.stats.direct += 1
                    } else {
                        self.stats.sweeps += 1
                    }
                }
                self.stats.checks += self.collision[7] as usize;
                self.stats.narrow += self.collision[8] as usize;
                if count < 0 {
                    return Err("Invalid collision pass");
                }
                for k in 0..count as usize {
                    let at = output + k * RECORD;
                    let mut event: [f64; RECORD] =
                        self.collision[at..at + RECORD].try_into().unwrap();
                    let (i, j) = (event[0] as usize, event[1] as usize);
                    if event[2] == -1. {
                        let surface = self.surfaces.get(&j).ok_or("Missing triangle surface")?;
                        let points =
                            surface.manifold(&self.bodies[i], &self.bodies[j], &mut event)?;
                        if points == 0 {
                            continue;
                        }
                        let first = !self.seen.contains(&((i * n + j) as f64));
                        event[2] = if first { points as f64 } else { 0. };
                        let (header, rows) = self.collision.split_at_mut(contacts::HEADER);
                        contacts::project(&mut rows[..n * STRIDE], &[], header, &mut event, first)
                            .map_err(|_| "Invalid mesh correction")?;
                    }
                    penetration |= event[7] > contacts::GAP;
                    if event[2] > 0. {
                        self.seen.push((i * n + j) as f64);
                        self.constrain(i, j, &event, h)?;
                    }
                    // The page has already moved its colliders. Replay each
                    // translation after reading the original lever arms.
                    for (id, sign) in [(i, 1.), (j, -1.)] {
                        let b = &mut self.bodies[id];
                        b.body.position = crate::geometry::add(
                            b.body.position,
                            vec3(&event[4..]),
                            sign * event[3] * b.inverse,
                        );
                    }
                }
                if self.collision[5] < 0. {
                    break;
                }
            }
            if !penetration {
                break;
            }
        }
        self.solve_constraints()?;
        for b in &mut self.bodies[fixed..] {
            if b.enabled {
                b.finish(h, b.acceleration)?;
            }
        }
        Ok(())
    }
    fn reset_constraints(&mut self) {
        self.ids.fill(0);
        self.members.clear();
        self.observed.clear();
        self.solve.clear();
        self.solve.resize(5, 0.);
    }
    fn solve_constraints(&mut self) -> Result<(), &'static str> {
        let count = (self.solve.len() - 5) / 66;
        if count > 0 {
            let supported = self.bodies.iter().filter(|b| b.supported).count();
            let p = &mut self.solve;
            p[..5].copy_from_slice(&[
                count as f64,
                self.members.len() as f64,
                supported as f64,
                self.bodies
                    .iter()
                    .any(|b| b.rolling.is_some_and(|v| v[0] < 0.)) as u8 as f64,
                self.angular as u8 as f64,
            ]);
            let speed = p.len() + 4 * count;
            p.resize(speed, 0.);
            for &id in &self.members {
                let b = &self.bodies[id].body;
                p.extend(self.bodies[id].contact_velocity());
                p.extend(b.spin);
            }
            let end = p.len();
            p.resize(end + 7, 0.);
            if relax::independent::run(p) != 0 {
                return Err("Contact solve failed");
            }
            self.stats.passes += p[end] as usize;
            self.stats.limit_hits += p[end + 1] as usize;
            self.stats.normal_blocks += p[end + 2] as usize;
            self.stats.friction_blocks += p[end + 3] as usize;
            self.stats.normal_peak = self.stats.normal_peak.max(p[end + 4] as usize);
            self.stats.friction_peak = self.stats.friction_peak.max(p[end + 5] as usize);
            self.stats.budget_hits += p[end + 6] as usize;
            for (&id, v) in self.members.iter().zip(p[speed..end].chunks_exact(6)) {
                if id < self.fixed {
                    self.bodies[id].receive_motor_impulse(vec3(v));
                    continue;
                }
                let b = &mut self.bodies[id].body;
                b.velocity = vec3(v);
                b.spin = vec3(&v[3..]);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn moving_box() -> Body {
        Body {
            shape: Shape::Box,
            ccd: false,
            half: [1.; 3],
            position: [1., 2., 3.],
            orientation: [0., 0., 1., 0.],
            velocity: [4., 5., 6.],
            spin: [0., 0., 2.],
            mass: Some(1.),
            friction: 0.5,
            restitution: 0.,
        }
    }

    #[test]
    fn two_sided_mesh_landing_keeps_source_face_after_tree_sort() {
        let command = crate::walk::Command {
            dt: 0.02,
            gravity: -10.,
            skin: 1e-4,
            min_up: 0.7,
            speed: 10.,
            step_height: 0.,
            snap: 0.,
            jump_speed: 0.,
            ballistic: true,
            axes: [0.; 2],
            jump: false,
        };
        let deck = Body {
            position: [10., 0., 2.],
            half: [8., 8., 1.],
            velocity: [0.; 3],
            spin: [0.; 3],
            mass: None,
            ..moving_box()
        };
        let vertices = [
            [-0.5, -0.5, 0.],
            [0.5, -0.5, 0.],
            [0.5, 0.5, 0.],
            [-0.5, 0.5, 0.],
        ];
        for shape in [Shape::Box, Shape::Sphere, Shape::Cylinder] {
            for winding in [[0, 1, 2, 0, 2, 3], [2, 1, 0, 3, 2, 0]] {
                let actor = Body {
                    shape,
                    position: [10., 0., 6.],
                    half: [1.; 3],
                    ..deck
                };
                let mut world =
                    World::with_walkers(vec![deck, actor], [0., 0., -10.], false, &[1]).unwrap();
                assert!(world.set_walk_surface(0, &vertices, &[0, 1, 4]).is_err());
                assert!(world.set_walk_surface(0, &vertices, &[0, 1, 1]).is_err());
                world
                    .set_walk_surface(0, &vertices, &winding.repeat(6))
                    .unwrap();
                let hit = world.walk(1, &command, -300.).unwrap();
                assert!(hit.grounded);
                assert_eq!(hit.support, Some(0));
                assert_eq!(hit.triangle, Some(0));
                assert!((hit.position[2] - 3.).abs() < 1e-9);
                world.bodies[1].body.position = [10., 0., -2.];
                let up = world.walk(1, &command, 300.).unwrap();
                assert!(up.blocked && !up.grounded);
                assert!(up.position[2] <= 1. && up.position[2] > 0.99);
                world.bodies[1].body.position = [22., 0., 6.];
                let miss = world.walk(1, &command, -300.).unwrap();
                assert!(!miss.grounded && miss.position[2] < 0.);
            }
        }
    }

    #[test]
    fn walk_sweeps_all_primitive_pairs_and_obeys_filters() {
        use Shape::*;
        let command = crate::walk::Command {
            dt: 0.02,
            gravity: -10.,
            skin: 1e-4,
            min_up: 0.7,
            speed: 1000.,
            step_height: 0.,
            snap: 0.,
            jump_speed: 0.,
            ballistic: true,
            axes: [1., 0.],
            jump: false,
        };
        for shape in [Sphere, Box, Cylinder] {
            for obstacle in [Sphere, Box, Cylinder] {
                let actor = Body {
                    shape,
                    position: [0.; 3],
                    velocity: [0.; 3],
                    spin: [0.; 3],
                    mass: None,
                    ..moving_box()
                };
                let wall = Body {
                    shape: obstacle,
                    position: [10., 0., 0.],
                    ..actor
                };
                let mut world =
                    World::with_walkers(vec![wall, actor], [0., 0., -10.], false, &[1]).unwrap();
                assert!(world.walk(0, &command, 0.).is_err());
                let hit = world.walk(1, &command, 0.).unwrap();
                assert!(
                    hit.blocked && (hit.position[0] - 8.).abs() < 1e-7,
                    "{:?}",
                    hit.position
                );
                world.reset_body(1).unwrap();
                assert_eq!(world.body(1).unwrap().position, actor.position);
                world.set_collision_groups(0, 1, 0).unwrap();
                let free = world.walk(1, &command, 0.).unwrap();
                assert!(!free.blocked && free.position[0] == 20.);
                world.set_enabled(1, false).unwrap();
                assert!(world.walk(1, &command, 0.).is_err());
            }
        }
    }

    #[test]
    fn walk_motor_limits_diagonal_acceleration_and_clears_on_reset() {
        let actor = Body {
            mass: None,
            velocity: [0.; 3],
            spin: [0.; 3],
            position: [0.; 3],
            ..moving_box()
        };
        let wall = Body {
            position: [3., 0., 0.],
            half: [1., 20., 20.],
            ..actor
        };
        let mut w = World::with_walkers(vec![wall, actor], [0., 0., -10.], false, &[1]).unwrap();
        assert!(w.set_walk_motor(0, 1., 1.).is_err());
        for value in [0., -1., f64::INFINITY, f64::NAN] {
            assert!(w.set_walk_motor(1, value, 1.).is_err());
            assert!(w.set_walk_motor(1, 1., value).is_err());
        }
        w.set_walk_motor(1, 2., 2.).unwrap();
        let cmd = crate::walk::Command {
            dt: 0.02,
            gravity: -10.,
            skin: 1e-4,
            min_up: 0.7,
            speed: 100.,
            step_height: 0.,
            snap: 0.,
            jump_speed: 0.,
            ballistic: true,
            axes: [0.6, 0.8],
            jump: false,
        };
        w.walk(1, &cmd, 0.).unwrap();
        assert_eq!(w.motor_velocity(1), Some([12., 16.]));
        w.walk(1, &cmd, 0.).unwrap();
        let hit = w.walk(1, &cmd, 0.).unwrap();
        assert!(hit.blocked);
        let [x, y] = w.motor_velocity(1).unwrap();
        assert!(x.abs() < 1e-8 && (y - 48.).abs() < 1e-8);
        w.reset_body(1).unwrap();
        assert_eq!(w.motor_velocity(1), Some([0.; 2]));
        w.walk(1, &cmd, 0.).unwrap();
        assert_eq!(w.motor_velocity(1), Some([12., 16.]));
        w.set_enabled(1, false).unwrap();
        assert_eq!(w.motor_velocity(1), Some([0.; 2]));
    }

    #[test]
    fn reset_replays_spawn_with_current_constraints_groups_and_loads() {
        let initial = moving_box();
        let mut world = World::new(vec![initial], [0., 0., -10.]).unwrap();
        world.remember_spawn(0).unwrap();
        world.restrict_rotation(0, 2).unwrap();
        world.bodies[0].groups = 0x20002;
        let props = world.bodies[0].props;
        world
            .set_loads(&[Load {
                force: [1.; 3],
                moment: [0., 0., 3.],
            }])
            .unwrap();
        let mut previous = None;
        for _ in 0..2 {
            world.step(0.1).unwrap();
            let b = world.body(0).unwrap();
            let state = (b.position, b.orientation, b.velocity, b.spin);
            assert_ne!(b.position, initial.position);
            assert_ne!(b.orientation, initial.orientation);
            assert_eq!(*previous.get_or_insert(state), state);
            world.impulse(0, [1.; 3], None).unwrap();
            world.remember_spawn(0).unwrap();
            world.reset_body(0).unwrap();
            let b = &world.bodies[0];
            assert_eq!(b.body.position, initial.position);
            assert_eq!(b.body.orientation, initial.orientation);
            assert_eq!(b.body.velocity, initial.velocity);
            assert_eq!(b.body.spin, initial.spin);
            assert!(b.constrained);
            assert_eq!(b.props, props);
            assert_eq!(b.groups, 0x20002);
            assert_eq!(b.travel, [0.; 3]);
            assert!(!b.pushed);
        }
    }

    #[test]
    fn reset_discards_only_contacts_and_pending_push_for_target() {
        let mut world = World::new(vec![moving_box(); 3], [0.; 3]).unwrap();
        world.remember_spawn(1).unwrap();
        world.impulse(0, [1.; 3], None).unwrap();
        world.impulse(1, [1.; 3], None).unwrap();
        let b = &mut world.bodies[1];
        b.hits = 2;
        b.supported = true;
        b.rolling = Some([1.; 11]);
        // Packed pairs (0, 1), (0, 2), (1, 2).
        world.resting = vec![(1, 0.1), (2, 0.2), (5, 0.3)];
        world.seen = vec![1., 2., 5.];
        world.touched = world.seen.clone();

        world.reset_body(1).unwrap();
        assert_eq!(world.resting, [(2, 0.2)]);
        assert_eq!(world.seen, [2.]);
        assert_eq!(world.contacts().collect::<Vec<_>>(), [(0, 2)]);
        let b = &world.bodies[1];
        assert_eq!(b.hits, 0);
        assert!(!b.supported && b.rolling.is_none() && !b.pushed);
        assert!(world.bodies[0].pushed);
        assert_eq!(world.bodies[0].body.velocity, [5., 6., 7.]);
    }

    #[test]
    fn reset_requires_a_registered_dynamic_body() {
        let fixed = Body {
            mass: None,
            velocity: [0.; 3],
            spin: [0.; 3],
            ..moving_box()
        };
        let mut world = World::new(vec![fixed, moving_box()], [0.; 3]).unwrap();
        assert!(world.remember_spawn(0).is_err());
        assert!(world.remember_spawn(usize::MAX).is_err());
        for index in [0, 1, usize::MAX] {
            assert!(world.reset_body(index).is_err());
        }
    }
}
