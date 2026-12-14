//! Compound spheres against static geometry. All impulses are solved in
//! principal axes so the inverse inertia tensor stays diagonal.
use super::dynamics::{
    add, box_distance, cross, dot, inverse_rotate, rotate, scale, Body, Loads, V,
};

const SKIN: f64 = 1e-9;
const UP: V = [0., 0., 1.];

fn sub(a: V, b: V) -> V {
    add(a, scale(b, -1.))
}

fn length(v: V) -> f64 {
    dot(v, v).sqrt()
}

fn mul(a: V, b: V) -> V {
    std::array::from_fn(|i| a[i] * b[i])
}

struct Contact {
    arm: V,
    normal: V,
    target: f64,
    normal_mass: f64,
    tangent_mass: f64,
    pressure: f64,
    friction_impulse: V,
}

fn solve(body: &mut Body, contacts: &mut [Contact], friction: f64) {
    let mut v = inverse_rotate(body.orientation, body.velocity);
    let mut w = body.omega;
    let inv_mass = body.mass.recip();
    let inv_i = body.inertia.map(f64::recip);

    // Accumulate impulses so later constraints can undo an overshoot.
    // Each target was computed from the same pre-impact velocity.
    let mut solve_friction = false;
    for iteration in 0..48 {
        let mut change: f64 = 0.;
        for c in &mut *contacts {
            let speed = dot(add(v, cross(w, c.arm)), c.normal);
            let next = (c.pressure + (c.target - speed) * c.normal_mass).max(0.);
            let delta = next - c.pressure;
            c.pressure = next;
            let impulse = scale(c.normal, delta);
            v = add(v, scale(impulse, inv_mass));
            w = add(w, mul(inv_i, cross(c.arm, impulse)));
            change = change.max(delta.abs() / c.normal_mass);
        }
        // Balance all supports before measuring slip at any one of them.
        solve_friction |= iteration >= 4 || change < 1e-8;
        if friction > 0. && solve_friction {
            for c in &mut *contacts {
                let u = add(v, cross(w, c.arm));
                let slip = sub(u, scale(c.normal, dot(u, c.normal)));
                let mut next = sub(c.friction_impulse, scale(slip, c.tangent_mass));
                let limit = friction * c.pressure;
                let magnitude = length(next);
                if magnitude > limit {
                    next = scale(next, limit / magnitude);
                }
                let impulse = sub(next, c.friction_impulse);
                c.friction_impulse = next;
                v = add(v, scale(impulse, inv_mass));
                w = add(w, mul(inv_i, cross(c.arm, impulse)));
                change = change.max(length(impulse) / c.tangent_mass);
            }
        }
        if change < 1e-11 {
            break;
        }
    }
    body.velocity = rotate(body.orientation, v);
    body.omega = w;
}

struct Scene<'a> {
    boxes: &'a [f64],
    shapes: &'a [(V, f64)],
    restitution: f64,
}

impl Scene<'_> {
    fn surfaces(&self, body: &Body, mut visit: impl FnMut(V, f64, V, f64)) {
        for &(offset, radius) in self.shapes {
            if radius <= 0. {
                continue;
            }
            let center = add(body.position, rotate(body.orientation, offset));
            visit(offset, radius, UP, center[2] - radius);
            for b in self.boxes.chunks_exact(6) {
                let (normal, distance) = box_distance(center, b);
                visit(offset, radius, normal, distance - radius);
            }
        }
    }

    fn resolve(&self, body: &mut Body, contacts: &mut Vec<Contact>, friction: f64) -> bool {
        let mut hit = false;
        let inv_i = body.inertia.map(f64::recip);
        let max_inv_i = inv_i.into_iter().fold(0., f64::max);
        for _ in 0..8 {
            contacts.clear();
            let mut depth = 0.;
            let mut correction = [0.; 3];
            let v = inverse_rotate(body.orientation, body.velocity);
            self.surfaces(body, |offset, radius, n, gap| {
                if gap > SKIN {
                    return;
                }
                if -gap > depth {
                    depth = -gap;
                    correction = scale(n, depth);
                }
                let normal = inverse_rotate(body.orientation, n);
                let arm = sub(offset, scale(normal, radius));
                let lever = cross(arm, normal);
                let speed = dot(add(v, cross(body.omega, arm)), normal);
                contacts.push(Contact {
                    arm,
                    normal,
                    target: -self.restitution * speed.min(0.),
                    normal_mass: (body.mass.recip() + dot(lever, mul(inv_i, lever))).recip(),
                    // Bound the inverse effective mass in every tangent direction.
                    tangent_mass: (body.mass.recip() + dot(arm, arm) * max_inv_i).recip(),
                    pressure: 0.,
                    friction_impulse: [0.; 3],
                });
            });
            if contacts.is_empty() {
                break;
            }
            hit = true;
            solve(body, contacts, friction);
            // Project without injecting kinetic energy. Recheck adjacent faces.
            body.position = add(body.position, correction);
            if depth <= SKIN {
                break;
            }
        }
        hit
    }

    fn safe_step(&self, body: &Body, mut dt: f64) -> f64 {
        self.surfaces(body, |offset, radius, n, gap| {
            // The closest plane supports the whole convex obstacle. The
            // rotating center's arc speed bounds its motion toward that plane.
            let rotation = length(cross(body.omega, offset));
            let closing = rotation - dot(body.velocity, n);
            if closing > 0. {
                // Near a surface allow small subdivisions to avoid asymptotic
                // steps on grazing paths. Never cross the sphere center.
                let travel = if rotation == 0. && gap > SKIN {
                    gap
                } else {
                    gap.max(0.25 * radius)
                };
                dt = dt.min(travel / closing);
            }
        });
        dt
    }
}

/// Advance a rigid body against z=0 and packed AABBs (center xyz, full extents).
/// Shapes are (body-local center, positive radius). Returns whether any sphere
/// touched during the step, including initial overlap or resting contact.
pub fn advance(
    body: &mut Body,
    loads: Loads,
    dt: f64,
    boxes: &[f64],
    shapes: &[([f64; 3], f64)],
    friction: f64,
    restitution: f64,
) -> bool {
    let scene = Scene {
        boxes,
        shapes,
        restitution: restitution.clamp(0., 1.),
    };
    body.kick(loads, dt);
    let mut remaining = dt;
    let mut contacts = Vec::new();
    let mut hit = false;
    loop {
        hit |= scene.resolve(body, &mut contacts, friction);
        if remaining <= 0. {
            return hit;
        }
        let step = scene.safe_step(body, remaining);
        if remaining - step == remaining {
            return hit;
        }
        body.drift(step);
        remaining -= step;
    }
}

#[cfg(test)]
mod tests {
    use super::super::dynamics::G;
    use super::*;

    fn body() -> Body {
        Body {
            position: [0., 0., 1.],
            velocity: [0.; 3],
            orientation: [0., 0., 0., 1.],
            omega: [0.; 3],
            mass: 2.,
            inertia: [1., 2., 3.],
        }
    }

    fn balanced() -> Loads {
        Loads {
            force: [0., 0., 2. * G],
            ..Loads::default()
        }
    }

    fn near(actual: f64, expected: f64) {
        assert!((actual - expected).abs() < 1e-9, "{actual} != {expected}");
    }

    #[test]
    fn rotated_offset_impact_uses_principal_inertia() {
        let mut b = body();
        // 90 degrees around x maps local y to world up.
        let h = 0.5_f64.sqrt();
        b.orientation = [h, 0., 0., h];
        b.velocity[2] = -5.;
        let shapes = [([1., 0., 0.], 1.)];
        assert!(advance(&mut b, balanced(), 0., &[], &shapes, 0., 0.5));
        // J = 7.5 / (1/2 + 1/3) = 9 along world z.
        near(b.velocity[2], -0.5);
        near(b.omega[2], 3.);
        near(b.omega[0], 0.);
        near(b.omega[1], 0.);
    }

    #[test]
    fn coulomb_limit_and_rolling_without_slip() {
        for (mu, impulse) in [(0.25, 0.5), (2., 1.)] {
            let mut b = body();
            b.velocity = [1., 0., -1.];
            assert!(advance(
                &mut b,
                balanced(),
                0.,
                &[],
                &[([0.; 3], 1.)],
                mu,
                0.
            ));
            // Unit arm, I_y=2. Slip decreases by J*(1/m + 1/I_y).
            near(b.velocity[0], 1. - impulse / 2.);
            near(b.omega[1], impulse / 2.);
            near(b.velocity[2], 0.);
        }
    }

    #[test]
    fn thin_wall_rebound_consumes_remaining_time() {
        let mut b = body();
        b.velocity[0] = 1000.;
        let wall = [5.101, 0., 1., 0.002, 2., 2.];
        let shapes = [([0.; 3], 0.1)];
        assert!(advance(&mut b, balanced(), 0.01, &wall, &shapes, 0., 0.5));
        near(b.position[0], 2.5);
        near(b.velocity[0], -500.);
    }

    #[test]
    fn fast_floor_impact() {
        let mut b = body();
        b.velocity[2] = -900.;
        let shapes = [([0.; 3], 0.1)];
        assert!(advance(&mut b, balanced(), 0.01, &[], &shapes, 0., 1.));
        near(b.position[2], 8.2);
        near(b.velocity[2], 900.);
    }

    #[test]
    fn rotating_arm_hits_wall_between_clear_endpoints() {
        let mut b = body();
        b.omega[2] = 100.;
        let wall = [0., 1., 1., 0.002, 0.3, 0.3];
        let shapes = [([1., 0., 0.], 0.05)];
        assert!(advance(&mut b, balanced(), 0.04, &wall, &shapes, 0., 0.));
        assert!(b.velocity[0] > 0. && b.omega[2] < 100.);
    }

    #[test]
    fn symmetric_support_stays_level() {
        let mut b = body();
        let shapes = [([-1., 0., 0.], 1.), ([1., 0., 0.], 1.)];
        for _ in 0..600 {
            assert!(advance(
                &mut b,
                Loads::default(),
                1. / 120.,
                &[],
                &shapes,
                0.6,
                0.
            ));
        }
        near(b.position[2], 1.);
        near(length(b.velocity), 0.);
        near(length(b.omega), 0.);
        near(b.orientation[1], 0.);
    }

    #[test]
    fn four_feet_share_weight_without_creeping() {
        let mut b = body();
        b.position[2] = 0.125;
        b.inertia = [0.032, 0.032, 0.056];
        let shapes = [
            ([-0.085, 0.08, -0.10], 0.025),
            ([0.085, 0.08, -0.10], 0.025),
            ([0.085, -0.08, -0.10], 0.025),
            ([-0.085, -0.08, -0.10], 0.025),
        ];
        for _ in 0..600 {
            advance(&mut b, Loads::default(), 1. / 120., &[], &shapes, 0.6, 0.);
        }
        assert!(
            length(sub(b.position, [0., 0., 0.125])) < 1e-7,
            "{:?}",
            b.position
        );
        assert!(length(b.omega) < 1e-7, "{:?}", b.omega);
    }
}
