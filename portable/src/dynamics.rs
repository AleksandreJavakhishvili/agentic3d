//! SI, Z up. Position and velocity are world vectors. Angular rates, moments
//! and diagonal inertia use the principal axes through the center of mass.
pub const G: f64 = 9.81;
pub type V = [f64; 3];
pub type Q = [f64; 4]; // body to world, xyzw

pub fn add(a: V, b: V) -> V {
    std::array::from_fn(|i| a[i] + b[i])
}
pub fn scale(a: V, s: f64) -> V {
    a.map(|x| x * s)
}
pub fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross([x, y, z]: V, [a, b, c]: V) -> V {
    [y * c - z * b, z * a - x * c, x * b - y * a]
}
pub fn rotate([x, y, z, w]: Q, v: V) -> V {
    let axis = [x, y, z];
    let t = scale(cross(axis, v), 2.0);
    add(v, add(scale(t, w), cross(axis, t)))
}
pub fn inverse_rotate([x, y, z, w]: Q, v: V) -> V {
    rotate([-x, -y, -z, w], v)
}

#[derive(Default)]
pub struct Loads {
    pub force: V,  // world
    pub torque: V, // body
}

impl Loads {
    /// Both the force and its application point are body-local.
    pub fn force_at(&mut self, orientation: Q, force: V, point: V) {
        self.force = add(self.force, rotate(orientation, force));
        self.torque = add(self.torque, cross(point, force));
    }

    pub fn drag(&mut self, velocity: V, wind: V, kg_per_sec: V) {
        for i in 0..3 {
            self.force[i] += (wind[i] - velocity[i]) * kg_per_sec[i];
        }
    }
}

pub struct Body {
    pub position: V,
    pub velocity: V,
    pub orientation: Q,
    pub omega: V,
    pub mass: f64,
    pub inertia: V,
}

impl Body {
    /// Semi-implicit Euler with gravity and Euler's rigid-body equation.
    pub fn advance(&mut self, loads: Loads, dt: f64) {
        self.kick(loads, dt);
        self.drift(dt);
    }

    pub(super) fn kick(&mut self, loads: Loads, dt: f64) {
        self.velocity = add(self.velocity, scale(loads.force, dt / self.mass));
        self.velocity[2] -= G * dt;

        let momentum = std::array::from_fn(|i| self.inertia[i] * self.omega[i]);
        let gyro = cross(self.omega, momentum);
        for (i, gyroscopic) in gyro.iter().enumerate() {
            self.omega[i] += dt * (loads.torque[i] - gyroscopic) / self.inertia[i];
        }
    }

    pub(super) fn drift(&mut self, dt: f64) {
        self.position = add(self.position, scale(self.velocity, dt));
        // q += q * (omega, 0) dt/2, then project back to the unit sphere.
        let [x, y, z, w] = self.orientation;
        let v = [x, y, z];
        let half = scale(self.omega, 0.5 * dt);
        let [a, b, c] = add(v, add(scale(half, w), cross(v, half)));
        let q = [a, b, c, w - dot(v, half)];
        let norm = q.iter().map(|x| x * x).sum::<f64>().sqrt();
        self.orientation = q.map(|x| x / norm);
    }

    // Inelastic, frictionless contact. The normal passes through the sphere center.
    fn resolve(&mut self, normal: V, depth: f64) -> bool {
        if depth < -1e-9 {
            return false;
        }
        self.position = add(self.position, scale(normal, depth.max(0.0)));
        self.velocity = add(
            self.velocity,
            scale(normal, -dot(self.velocity, normal).min(0.0)),
        );
        true
    }

    /// Ground and packed centered AABBs (xyz, full extents).
    pub fn contacts(&mut self, radius: f64, boxes: &[f64]) -> bool {
        let mut hit = false;
        // Revisit constraints after projection at wall/floor intersections.
        for _ in 0..4 {
            let before = self.position;
            hit |= self.resolve([0., 0., 1.], radius - self.position[2]);
            for b in boxes.chunks_exact(6) {
                let (normal, distance) = box_distance(self.position, b);
                hit |= self.resolve(normal, radius - distance);
            }
            if self.position == before {
                break;
            }
        }
        hit | self.resolve([0., 0., 1.], radius - self.position[2])
    }
}

/// Outward normal and signed distance to a centered box with full extents.
pub(super) fn box_distance(point: V, b: &[f64]) -> (V, f64) {
    let local: V = std::array::from_fn(|i| point[i] - b[i]);
    let half: V = std::array::from_fn(|i| b[i + 3].abs() * 0.5);
    let delta = std::array::from_fn(|i| local[i] - local[i].clamp(-half[i], half[i]));
    let d = dot(delta, delta).sqrt();
    if d > 0.0 {
        return (scale(delta, 1.0 / d), d);
    }
    // Embedded center has no closest-point normal. Exit via nearest face.
    let gap = |i: usize| half[i] - local[i].abs();
    let mut axis = 2;
    for i in 0..2 {
        if gap(i) < gap(axis) {
            axis = i;
        }
    }
    let mut n = [0.; 3];
    n[axis] = local[axis].signum();
    (n, -gap(axis))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn body() -> Body {
        Body {
            position: [0., 0., 2.],
            velocity: [0.; 3],
            orientation: [0., 0., 0., 1.],
            omega: [0.; 3],
            mass: 2.,
            inertia: [1., 2., 3.],
        }
    }
    #[test]
    fn offset_load_and_direct_torque() {
        let mut b = body();
        let mut loads = Loads::default();
        loads.force_at(b.orientation, [0., 0., 2. * G], [1., 0., 0.]);
        loads.torque[2] += 3.;
        b.advance(loads, 0.1);
        assert_eq!(b.velocity, [0.; 3]);
        assert!((b.omega[1] + 0.1 * G).abs() < 1e-12);
        assert!((b.omega[2] - 0.1).abs() < 1e-12);
        assert!(rotate(b.orientation, [0., 0., 1.])[0] < 0.);
    }
    #[test]
    fn edge_and_embedded_center() {
        let mut b = body();
        let wall = [0., 0., 2., 2., 2., 2.];
        b.position = [1.1, 1.1, 2.];
        b.velocity = [-1., -1., 2.];
        assert!(b.contacts(0.25, &wall));
        assert!((b.position[0] - 1. - 0.25 / 2f64.sqrt()).abs() < 1e-10);
        assert!(b.velocity[0].abs() < 1e-10);
        assert_eq!(b.velocity[2], 2.);
        b.position = [-0.9, 0., 2.];
        assert!(b.contacts(0.25, &wall));
        assert_eq!(b.position[0], -1.25);
    }
}
