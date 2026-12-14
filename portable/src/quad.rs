//! Fixed-step virtual trainer. All persistent data lives in the caller's state.
use super::components::{actuator, observe, remaining_wh, wind};
use super::dynamics::{cross, inverse_rotate, scale, Body, Loads, G, V};

const DT: f64 = 1.0 / 120.0;
const RADIUS: f64 = 0.25;
const ARM: f64 = 0.14;
const REACTION: f64 = 0.025;
// Clockwise from front left, viewed from above. Third sign is body yaw torque.
const ROTORS: [V; 4] = [[-1., 1., 1.], [1., 1., -1.], [1., -1., 1.], [-1., -1., -1.]];

fn body(s: &[f64], mass: f64) -> Body {
    Body {
        position: s[..3].try_into().unwrap(),
        velocity: s[3..6].try_into().unwrap(),
        orientation: s[6..10].try_into().unwrap(),
        omega: s[10..13].try_into().unwrap(),
        mass,
        inertia: scale([0.016, 0.016, 0.028], mass),
    }
}

fn sensors(s: &mut [f64], b: &Body, seed: u64, previous: V) {
    let r = observe(b, previous, DT, s[18] as u64, seed, [0.03, 0.2, 0.002]);
    s[21..24].copy_from_slice(&r.specific_force);
    s[24..27].copy_from_slice(&r.local_position);
    s[27..30].copy_from_slice(&r.angular_rate);
}

fn watts(motors: &[f64]) -> f64 {
    4.0 + motors.iter().map(|&n| 7.0 * n * n.sqrt()).sum::<f64>()
}

fn contact(s: &mut [f64], b: &mut Body, c: &[f64]) {
    let hit = b.contacts(RADIUS, &c[10..]);
    if hit && s[19] == 0. {
        s[20] += 1.;
    }
    s[19] = if hit { 1. } else { 0. };
    s[..3].copy_from_slice(&b.position);
    s[3..6].copy_from_slice(&b.velocity);
    s[6..10].copy_from_slice(&b.orientation);
    s[10..13].copy_from_slice(&b.omega);
}

pub fn reset(state: &mut [f64], config: &[f64]) {
    let s = &mut state[..32];
    s.fill(0.);
    s[..3].copy_from_slice(&config[7..10]);
    s[9] = 1.;
    s[17] = config[1];
    if s[17] > 0. {
        s[13..17].fill(config[0] * G / 4.);
        s[30] = watts(&s[13..17]);
    }
    let mut b = body(s, config[0]);
    contact(s, &mut b, config);
    sensors(s, &b, config[6] as u64, [0.; 3]);
}

fn targets(b: &Body, u: &[f64], air: V) -> [f64; 4] {
    // Match world up in body coordinates, leaving heading free. At full
    // tilt the horizontal acceleration balances linear drag at 5 m/s.
    let up = inverse_rotate(b.orientation, [0., 0., 1.]);
    let slope = 6.25 / G / ((u[0] * u[0] + u[1] * u[1]).sqrt()).max(1.);
    let target = [-u[0] * slope, -u[1] * slope, 1.];
    let error = cross(
        scale(
            target,
            1. / (1. + target[0].powi(2) + target[1].powi(2)).sqrt(),
        ),
        up,
    );
    let ax = 144. * error[0] - 19. * b.omega[0];
    let ay = 144. * error[1] - 19. * b.omega[1];
    let az = (9. * (2.2 * u[3] - b.omega[2])).clamp(-7., 7.);
    let vertical = G + 6. * (2. * u[2] - b.velocity[2]) + 0.6 * (b.velocity[2] - air[2]);
    let collective = b.mass * (vertical / up[2].max(0.5)).clamp(0., 2.2 * G);
    ROTORS.map(|[x, y, sign]| {
        let tilt = (y * b.inertia[0] * ax - x * b.inertia[1] * ay) / ARM;
        let yaw = sign * b.inertia[2] * az / REACTION;
        ((collective + tilt + yaw) * 0.25).clamp(0., 0.75 * b.mass * G)
    })
}

pub fn step(state: &mut [f64], config: &[f64], control: &[f64]) {
    let s = state;
    let mut b = body(s, config[0]);
    let previous = b.velocity;
    let air = wind(
        [config[2], config[3], config[4]],
        config[5],
        config[6] as u64,
        s[18] as u64,
        120,
    );
    let mut loads = Loads::default();
    loads.drag(previous, air, scale([1.25, 1.25, 0.6], b.mass));
    loads.torque = scale(b.omega, -0.01 * b.mass);
    if s[17] > 0. {
        let demand = targets(&b, control, air);
        for (i, [x, y, sign]) in ROTORS.into_iter().enumerate() {
            let n = &mut s[13 + i];
            *n = actuator(*n, demand[i], 0.035, DT);
            loads.force_at(b.orientation, [0., 0., *n], [ARM * x, ARM * y, 0.]);
            loads.torque[2] += sign * REACTION * *n;
        }
        s[30] = watts(&s[13..17]);
        s[17] = remaining_wh(s[17], s[30], DT);
    }
    // Report end-of-tick motor and power state even on the cutoff tick.
    if s[17] == 0. {
        s[13..17].fill(0.);
        s[30] = 0.;
    }
    b.advance(loads, DT);
    contact(s, &mut b, config);
    s[18] += 1.;
    sensors(s, &b, config[6] as u64, previous);
}

#[cfg(test)]
mod tests {
    use super::*;
    const C: [f64; 10] = [1., 30., 0., 0., 0., 0., 42., 0., 0., 2.];
    const IDLE: [f64; 4] = [0.; 4];
    fn start(c: &[f64]) -> [f64; 32] {
        let mut s = [f64::NAN; 32];
        reset(&mut s, c);
        s
    }
    fn run(s: &mut [f64], c: &[f64], u: [f64; 4], ticks: usize) {
        for _ in 0..ticks {
            step(s, c, &u);
        }
    }
    #[test]
    fn hover_and_energy() {
        let mut s = start(&C);
        run(&mut s, &C, IDLE, 1200);
        assert_eq!(s[18], 1200.);
        assert!((s[2] - 2.).abs() < 1e-9);
        assert!((s[23] - G).abs() < 0.031);
        assert!(s[30] > 0. && (30. - s[17] - s[30] / 360.).abs() < 1e-9);
        assert_eq!(s[31], 0.);
    }
    #[test]
    fn combined_commands_and_motor_lag() {
        let mut s = start(&C);
        let hover = s[13];
        step(&mut s, &C, &[0., 0., 0., 1.]);
        assert!(s[13] > hover && s[13] < hover * 1.3);
        assert_eq!(s[13], s[15]);
        assert!(s[14] < hover && s[14] == s[16]);
        for sign in [1., -1., 1., -1.] {
            run(&mut s, &C, [sign, -sign, sign, sign], 240);
            assert!(s.iter().all(|v| v.is_finite()));
            assert!((s[5] - sign * 2.).abs() < 0.15, "{s:?}");
        }
        run(&mut s, &C, IDLE, 480);
        assert!(s[6].hypot(s[7]) < 0.001);
        assert!(s[10..13].iter().all(|v| v.abs() < 0.001));
    }

    #[test]
    fn commands_and_recovery() {
        for axis in 0..3 {
            let mut s = start(&C);
            let mut u = IDLE;
            u[axis] = 1.;
            run(&mut s, &C, u, 480);
            assert!((s[3 + axis] - [5., 5., 2.][axis]).abs() < 0.1, "{s:?}");
            run(&mut s, &C, IDLE, 480);
            assert!(s[3..6].iter().all(|v| v.abs() < 0.1));
            assert!(s[6].hypot(s[7]) < 0.001);
        }
        let mut s = start(&C);
        run(&mut s, &C, [0., 0., 0., 1.], 100);
        assert!(s[8] > 0.6 && s[12] > 2.);
        assert!((s[6..10].iter().map(|v| v * v).sum::<f64>() - 1.).abs() < 1e-12);
    }
    #[test]
    fn wind_and_replay() {
        let mut c = C;
        c[2] = 3.;
        c[5] = 0.5;
        let mut s = start(&c);
        run(&mut s, &c, IDLE, 240);
        let mut copy = s;
        run(&mut s, &c, IDLE, 240);
        run(&mut copy, &c, IDLE, 240);
        assert_eq!(s, copy);
        assert!(s[0] > 7.);
        c[6] += 1.;
        assert_ne!(start(&c)[21..30], start(&C)[21..30]);
    }
    #[test]
    fn wall_entries_then_battery_cutoff() {
        let c = [C.as_slice(), &[0., 3., 2., 10., 0.2, 4.]].concat();
        let mut s = start(&c);
        let forward = [0., 1., 0., 0.];
        run(&mut s, &c, forward, 360);
        assert!((s[1] - 2.65).abs() < 1e-9);
        assert_eq!(&s[19..21], &[1., 1.]);
        run(&mut s, &c, [0., -1., 0., 0.], 120);
        assert_eq!(s[19], 0.);
        run(&mut s, &c, forward, 360);
        assert_eq!(s[20], 2.);
        s[17] = 1e-9;
        step(&mut s, &c, &IDLE);
        assert_eq!(&s[13..18], &[0.; 5]);
        assert_eq!(s[30], 0.);
        run(&mut s, &c, IDLE, 360);
        assert_eq!(s[2], RADIUS);
        assert_eq!(&s[13..18], &[0.; 5]);
        assert_eq!(s[30], 0.);
    }
}
