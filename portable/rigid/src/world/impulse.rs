//! Instantaneous world impulses and transmission through existing faces.
use super::{contacts, motion, Point, World, MATERIAL, RECORD, STRIDE};
use crate::geometry::{add, cross, length, rotate, sub, vec3, Q, V};

struct Impulse {
    linear: V,
    angular: V,
    arm: V,
}
impl Impulse {
    fn apply(self, props: &[f64], inv: f64, q: Q, v: V, w: V) -> Option<(V, V)> {
        let v = add(v, self.linear, inv);
        let mut spin = w;
        for m in [self.angular, cross(self.arm, self.linear)] {
            if m != [0.; 3] {
                spin = add(spin, motion::torque(props, q, m), 1.)
            }
        }
        v.iter()
            .chain(&spin)
            .all(|x| x.is_finite())
            .then_some((v, spin))
    }
}

// Inertia, inverse mass, orientation, velocity, spin, impulse, explicit
// angular impulse and world-space lever arm. Keep synchronous reads valid.
pub(crate) fn run(p: &mut [f64]) -> i32 {
    if p.len() != 42 || !p.iter().all(|x| x.is_finite()) || p[22] < 0. {
        return -1;
    }
    let push = Impulse {
        linear: vec3(&p[33..]),
        angular: vec3(&p[36..]),
        arm: vec3(&p[39..]),
    };
    let Some((v, w)) = push.apply(
        &p[..22],
        p[22],
        p[23..27].try_into().unwrap(),
        vec3(&p[27..]),
        vec3(&p[30..]),
    ) else {
        return -1;
    };
    p[27..30].copy_from_slice(&v);
    p[30..33].copy_from_slice(&w);
    0
}

impl World {
    /// Apply once, before any subdivisions. The point is in mm and the
    /// linear impulse in kg mm/s. Positions stay unchanged until stepping.
    pub fn impulse(
        &mut self,
        id: usize,
        linear: V,
        point: Option<Point>,
    ) -> Result<(), &'static str> {
        let b = self
            .bodies
            .get_mut(id)
            .filter(|b| b.inverse > 0.)
            .ok_or("Impulse requires a dynamic body")?;
        if !b.enabled {
            return Ok(());
        }
        let body = &mut b.body;
        let arm = match point {
            Some(Point::World(p)) => sub(p, body.position),
            Some(Point::Local(p)) => sub(
                add(body.position, rotate(body.orientation, p), 1.),
                body.position,
            ),
            None => [0.; 3],
        };
        (body.velocity, body.spin) = Impulse {
            linear,
            angular: [0.; 3],
            arm,
        }
        .apply(
            &b.props,
            b.inverse,
            body.orientation,
            body.velocity,
            body.spin,
        )
        .ok_or("Invalid impulse")?;
        b.pushed = true;
        Ok(())
    }

    // Resolve after all impulses and before drift. Recheck manifolds at
    // their current poses because projection may have separated the pair.
    pub(super) fn transmit(&mut self, h: f64) -> Result<(), &'static str> {
        if !self.bodies.iter().any(|b| b.pushed) {
            return Ok(());
        }
        let n = self.bodies.len();
        let gap = 0.5 * length(self.gravity) * h * h;
        self.reset_constraints();
        for b in &mut self.bodies {
            b.supported = false;
            b.rolling = None;
        }
        let candidates = std::mem::take(&mut self.resting);
        for &(key, mu) in &candidates {
            let (i, j) = (key / n, key % n);
            let (a, b) = (&self.bodies[i], &self.bodies[j]);
            if !a.enabled
                || !b.enabled
                || (!a.pushed && !b.pushed)
                || (a.active_groups() >> 16) & b.active_groups() == 0
                || (b.active_groups() >> 16) & a.active_groups() == 0
            {
                continue;
            }
            self.stats.checks += 1;
            self.stats.narrow += 1;
            let mut left = [0.; STRIDE];
            let mut right = [0.; STRIDE];
            a.collider(&mut left, i, 0.);
            b.collider(&mut right, j, 0.);
            let mut event = [0.; RECORD];
            let count = contacts::primitive(&left, &right, true, gap, &mut event[4..])
                .map_err(|_| "Invalid resting contact")?;
            if count < 3 {
                continue;
            }
            event[2] = count as f64;
            event[MATERIAL] = mu;
            // Both bodies have zero restitution for a resting face.
            self.constrain(i, j, &event, h)?;
            self.touched.push(key as f64);
        }
        for b in &mut self.bodies {
            b.pushed = false;
        }
        self.solve_constraints()
    }
}
