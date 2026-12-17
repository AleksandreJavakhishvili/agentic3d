//! Batch already-cast wheel hits for the shared vehicle solver.
use super::{Load, World};
use crate::{geometry::vec3, motion::PROPS, relax, LIMIT};

const HEADER: usize = 6;
const ROW: usize = 84;
const BODY: usize = PROPS + 14;

/// World-space hit with lengths in mm. Carry roll_rad across ticks.
#[derive(Default, Clone)]
pub struct Contact {
    pub chassis: usize,
    pub ground: usize,
    pub point: [f64; 3],
    pub normal: [f64; 3],
    pub steer_deg: f64,
    pub roll_rad: f64,
    pub rest_length: f64,
    pub radius: f64,
    pub distance: f64,
    pub damping: f64,
    pub stiffness: f64,
    pub grip: f64,
    pub friction: f64,
    pub throttle: f64,
    pub drive_n: f64,
    /// Total powered wheels on this chassis, or zero for an undriven wheel.
    pub powered: usize,
    pub brake: f64,
    pub brake_n: f64,
    /// Total wheels on this chassis, including airborne wheels.
    pub wheels: usize,
    pub normal_n: f64,
    pub longitudinal_n: f64,
    pub lateral_n: f64,
    /// Negative for a rejected hit, which leaves roll_rad unchanged.
    pub compression_mm: f64,
}

/// Accumulate wheel reactions into one external load per world body.
/// Loads stay in kg mm/s² and kg mm²/s². Only wheel readings use newtons.
/// The caller installs the combined loads with World::set_loads.
pub fn solve(
    world: &World,
    dt: f64,
    contacts: &mut [Contact],
    loads: &mut [Load],
    scratch: &mut Vec<f64>,
) -> Result<(), &'static str> {
    if contacts.is_empty() {
        return Ok(());
    }
    if loads.len() != world.bodies.len() {
        return Err("Expected one load per body");
    }
    if contacts.len() > LIMIT {
        return Err("Too many vehicle contacts");
    }

    // World admits at most 256 bodies. Assign one-based packet slots in
    // first-hit order so all wheels share the same endpoint velocities.
    let mut slots = [0usize; 256];
    let mut count = 0;
    let velocities = HEADER + ROW * contacts.len();
    scratch.resize(velocities, 0.);
    for (c, row) in contacts.iter().zip(scratch[HEADER..].chunks_exact_mut(ROW)) {
        for (id, index) in row[..2].iter_mut().zip([c.chassis, c.ground]) {
            if index >= loads.len() {
                return Err("Invalid vehicle body index");
            }
            if slots[index] == 0 {
                count += 1;
                slots[index] = count;
            }
            *id = slots[index] as f64;
        }
        row[2..5].copy_from_slice(&c.normal);
        row[5..8].copy_from_slice(&c.point);
        row[8] = c.steer_deg;
        row[69] = c.roll_rad;
        row[71..].copy_from_slice(&[
            c.rest_length,
            c.radius,
            c.distance,
            c.damping,
            c.stiffness,
            c.grip,
            c.friction,
            c.throttle,
            c.drive_n,
            c.powered as f64,
            c.brake,
            c.brake_n,
            c.wheels as f64,
        ]);
    }
    let bodies = velocities + 6 * count;
    scratch.resize(bodies + BODY * count, 0.);
    scratch[..3].copy_from_slice(&[contacts.len() as f64, count as f64, dt]);
    scratch[3..HEADER].copy_from_slice(&world.gravity);
    for (i, rigid) in world.bodies.iter().enumerate() {
        if slots[i] == 0 {
            continue;
        }
        let slot = slots[i] - 1;
        let v = velocities + 6 * slot;
        scratch[v..v + 3].copy_from_slice(&rigid.body.velocity);
        scratch[v + 3..v + 6].copy_from_slice(&rigid.body.spin);
        let b = &mut scratch[bodies + BODY * slot..];
        b[..PROPS].copy_from_slice(&rigid.props);
        b[22] = rigid.inverse;
        b[23..26].copy_from_slice(&rigid.body.position);
        b[26..30].copy_from_slice(&rigid.body.orientation);
        b[30..33].copy_from_slice(&loads[i].force);
        b[33..36].copy_from_slice(&loads[i].moment);
    }

    if relax::vehicle::run(scratch) != contacts.len() as i32 {
        return Err("Invalid wheel solver packet");
    }
    for (i, load) in loads.iter_mut().enumerate().skip(world.fixed) {
        if slots[i] != 0 {
            let at = bodies + BODY * (slots[i] - 1);
            load.force = vec3(&scratch[at + 30..]);
            load.moment = vec3(&scratch[at + 33..]);
        }
    }
    for (c, row) in contacts
        .iter_mut()
        .zip(scratch[HEADER..velocities].chunks_exact(ROW))
    {
        c.compression_mm = row[70];
        if c.compression_mm < 0. {
            c.normal_n = 0.;
            c.longitudinal_n = 0.;
            c.lateral_n = 0.;
        } else {
            c.normal_n = row[66];
            c.longitudinal_n = row[67];
            c.lateral_n = row[68];
            c.roll_rad = row[69];
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{Body, Shape};
    use super::*;

    fn body(mass: Option<f64>) -> Body {
        Body {
            shape: Shape::Box,
            ccd: false,
            half: [100.; 3],
            position: [0.; 3],
            orientation: [0., 0., 0., 1.],
            velocity: [0.; 3],
            spin: [0.; 3],
            mass,
            friction: 1.,
            restitution: 0.,
        }
    }

    fn hit() -> Contact {
        Contact {
            chassis: 1,
            ground: 0,
            normal: [0., 0., 1.],
            rest_length: 200.,
            radius: 100.,
            distance: 250.,
            stiffness: 10000.,
            grip: 1.,
            friction: 1.,
            wheels: 1,
            ..Contact::default()
        }
    }

    fn close(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-8, "{a} != {b}");
    }

    #[test]
    fn off_center_spring_includes_external_load_and_box_inertia() {
        let world = World::new(vec![body(None), body(Some(2.))], [0., 0., -1000.]).unwrap();
        let mut loads = [Load::default(); 2];
        loads[1].force[2] = 2000.;
        loads[1].moment[1] = -400000.;
        let mut hits = [Contact {
            point: [100., 0., 0.],
            ..hit()
        }];
        solve(&world, 0.01, &mut hits, &mut loads, &mut vec![]).unwrap();

        // Force cancels gravity. Torque gives 30 mm/s at the hit.
        // Effective inverse mass = 1/2 + 100² / (2 * 20000 / 3).
        let impulse = (5000. - 30.) / (1. + 1.25);
        close(hits[0].normal_n, impulse / 10.);
        close(hits[0].compression_mm, 50.);
        close(loads[1].force[2], 2000. + impulse * 100.);
        close(loads[1].moment[1], -400000. - impulse * 10000.);
        assert_eq!(loads[0].force, [0.; 3]);
        assert_eq!(loads[0].moment, [0.; 3]);
    }

    #[test]
    fn shared_ground_roll_and_rejected_hits() {
        let mut ground = body(Some(2.));
        ground.velocity[1] = 50.;
        let world = World::new(vec![ground, body(Some(2.))], [0.; 3]).unwrap();
        let mut loads = [Load::default(); 2];
        let mut hits = vec![
            Contact {
                throttle: 1.,
                drive_n: 20.,
                powered: 2,
                wheels: 2,
                roll_rad: 1.,
                ..hit()
            };
            2
        ];
        let mut scratch = vec![];
        solve(&world, 0.01, &mut hits, &mut loads, &mut scratch).unwrap();
        for hit in &hits {
            close(hit.longitudinal_n, 10.);
            close(hit.roll_rad, 1. - (200. - 50.) * 0.01 / 100.);
        }
        close(loads[1].force[1], 20000.);
        assert_eq!(loads[0].force, loads[1].force.map(|x| -x));
        let before = loads;
        let roll = hits[0].roll_rad;
        for hit in &mut hits {
            hit.normal = [1., 0., 0.];
            hit.lateral_n = 5.;
        }
        solve(&world, 0.01, &mut hits, &mut loads, &mut scratch).unwrap();
        for hit in hits {
            assert!(hit.compression_mm < 0.);
            assert_eq!(hit.roll_rad, roll);
            assert_eq!([hit.normal_n, hit.longitudinal_n, hit.lateral_n], [0.; 3]);
        }
        for (a, b) in loads.iter().zip(before) {
            assert_eq!(a.force, b.force);
            assert_eq!(a.moment, b.moment);
        }
    }

    #[test]
    fn invalid_batch_leaves_outputs_untouched() {
        let world = World::new(vec![body(None), body(Some(2.))], [0.; 3]).unwrap();
        let mut loads = [Load::default(); 2];
        let mut hits = [hit(), hit()];
        for ground in [1, usize::MAX] {
            hits[1].ground = ground;
            assert!(solve(&world, 0.01, &mut hits, &mut loads, &mut vec![]).is_err());
            assert_eq!(hits[0].compression_mm, 0.);
            assert_eq!(loads[1].force, [0.; 3]);
        }
    }
}
