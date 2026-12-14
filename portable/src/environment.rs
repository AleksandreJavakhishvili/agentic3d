//! Replayable conditions for the virtual park. Distances are metres, Z is up.
use super::components::{actuator, observe, wind};
use super::dynamics::{add, inverse_rotate, rotate, scale, Body, Loads, V};

const HZ: u32 = 120;

/// Horizontal shear is fractional wind speed change per metre near the
/// ground. Limit its effective height to 30 m for high-altitude excursions.
pub fn air(base: V, gust: f64, seed: u64, tick: u64, position: V, shear: f64) -> V {
    let [x, y, z] = position;
    let gain = (1. + shear * z.clamp(0., 30.)).max(0.);
    let mean = [base[0] * gain, base[1] * gain, base[2]];
    if gust == 0. {
        return mean;
    }
    // Blend two smooth gust histories across the park. Triangle waves
    // keep the weights continuous and bounded without platform trig.
    let wave = |v: f64| 1. - (v.rem_euclid(2.) - 1.).abs();
    let weight = (wave(x / 24.) + wave(y / 19.) + wave(z / 12.)) / 3.;
    let a = wind(mean, gust * (1. - weight), seed, tick, HZ);
    wind(a, gust * weight, seed ^ 0xa637_ef15, tick, HZ)
}

/// World force in N. Keep the trainer's world-axis linear damping and
/// add pressure drag along the moving body's principal axes.
pub fn drag(b: &Body, wind: V, density: f64) -> V {
    let mut loads = Loads::default();
    loads.drag(b.velocity, wind, scale([1.25, 1.25, 0.6], b.mass));
    let flow = inverse_rotate(b.orientation, add(wind, scale(b.velocity, -1.)));
    // Effective drag areas (Cd * area, m²) for the virtual trainer.
    let areas = [0.008, 0.006, 0.018];
    let quadratic =
        std::array::from_fn(|i| 0.5 * density.max(0.) * areas[i] * flow[i] * flow[i].abs());
    add(loads.force, rotate(b.orientation, quadratic))
}

/// Lift multiplier, tapering to unity by half a metre of clearance.
pub fn ground_gain(clearance: f64) -> f64 {
    1. + 0.12 * (1. - clearance.clamp(0., 0.5) / 0.5).powi(2)
}

/// Nonnegative thrust in N with first-order lag in seconds.
pub fn motor(current: f64, target: f64, lag: f64, dt: f64) -> f64 {
    if dt <= 0. {
        return current.max(0.);
    }
    actuator(current.max(0.), target.max(0.), lag.max(0.), dt)
}

/// Terminal volts, amperes and watts drawn from stored energy (including
/// resistive losses). The virtual pack spans 13.2–16.8 V open circuit.
/// Treat shaft demand as electrical load with ideal conversion.
pub fn battery(
    remaining_wh: f64,
    capacity_wh: f64,
    shaft_w: f64,
    resistance: f64,
) -> (f64, f64, f64) {
    if remaining_wh <= 0. || capacity_wh <= 0. {
        return (0., 0., 0.);
    }
    let open = 13.2 + 3.6 * (remaining_wh / capacity_wh).min(1.);
    let r = resistance.max(0.);
    // Solve P = I (open - I R) on the high-voltage branch, limiting
    // infeasible demands to the maximum transferable power.
    let power = if r > 0. {
        shaft_w.min(open * open / (4. * r))
    } else {
        shaft_w
    }
    .max(0.);
    let volts = 0.5 * (open + (open * open - 4. * r * power).max(0.).sqrt());
    let amps = power / volts;
    (volts, amps, open * amps)
}

/// Sample the IMU each tick. Position is held between fixes, starting at
/// tick zero. All errors can be reconstructed without extra state slots.
pub fn sample(
    state: &mut [f64],
    b: &Body,
    previous: V,
    seed: u64,
    noise_scale: f64,
    gps_ticks: u64,
) {
    let tick = state[18] as u64;
    let bounds = scale([0.03, 0.2, 0.002], noise_scale.max(0.));
    let readings = observe(
        b,
        previous,
        1. / f64::from(HZ),
        tick,
        seed,
        scale(bounds, 0.7),
    );
    let values = [
        readings.specific_force,
        readings.local_position,
        readings.angular_rate,
    ];
    for (group, reading) in values.into_iter().enumerate() {
        if group == 1 && !tick.is_multiple_of(gps_ticks.max(1)) {
            continue;
        }
        // Use separate seeded vector streams for fixed bias and smooth
        // 30-second drift. Reserve 70% of each error bound for white noise.
        let key = seed ^ (0xb1a5_0000 + group as u64);
        let bias = wind([0.; 3], 0.2 * bounds[group], key, 0, HZ);
        let offset = wind(bias, 0.1 * bounds[group], key ^ 0x8000, tick, 30 * HZ);
        let start = 21 + 3 * group;
        state[start..start + 3].copy_from_slice(&add(reading, offset));
    }
}

#[cfg(test)]
mod tests {
    use super::super::dynamics::G;
    use super::*;

    fn body() -> Body {
        Body {
            position: [1., 2., 3.],
            velocity: [0.; 3],
            orientation: [0., 0., 0., 1.],
            omega: [0.; 3],
            mass: 1.,
            inertia: [1.; 3],
        }
    }

    #[test]
    fn weather_is_local_and_replayable() {
        let base = [2., -1., 0.5];
        assert_eq!(air(base, 0., 5, 120, [0., 0., 10.], 0.1), [4., -2., 0.5]);
        let at = |p, t| air(base, 1., 5, t, p, 0.);
        let origin = at([0.; 3], 120);
        assert_eq!(origin, wind(base, 1., 5, 120, HZ));
        assert_ne!(origin, at([8., 0., 0.], 120));
        assert_ne!(origin, at([0., 0., 8.], 120));
        assert_ne!(origin, at([0.; 3], 240));
        assert_eq!(origin, at([0.; 3], 120));
    }

    #[test]
    fn pressure_drag_rotates_and_scales_quadratically() {
        let mut b = body();
        b.velocity[0] = 4.;
        assert_eq!(drag(&b, b.velocity, 1.2), [0.; 3]);
        assert_eq!(drag(&b, [0.; 3], 0.), [-5., 0., 0.]);
        let x = drag(&b, [0.; 3], 1.)[0];
        assert!(x < -5.);
        let q = std::f64::consts::FRAC_1_SQRT_2;
        b.orientation = [0., q, 0., q];
        let tilted = drag(&b, [0.; 3], 1.)[0];
        assert!(tilted < x);
        b.velocity[0] *= 2.;
        assert!((drag(&b, [0.; 3], 1.)[0] + 10. - 4. * (tilted + 5.)).abs() < 1e-12);
    }

    #[test]
    fn thrust_and_ground_limits() {
        assert_eq!(ground_gain(-1.), ground_gain(0.));
        assert!(ground_gain(0.) > ground_gain(0.25) && ground_gain(0.25) > 1.);
        assert_eq!(ground_gain(2.), 1.);
        assert_eq!(motor(1., 3., 0., 0.), 1.);
        assert_eq!(motor(1., 3., 0., 0.1), 3.);
        assert_eq!(motor(1., 3., 0.1, 0.1), 2.);
        assert_eq!(motor(1., -1., 0., 0.1), 0.);
    }

    #[test]
    fn sag_and_energy_balance() {
        let open = battery(30., 30., 0., 0.1).0;
        let (v, i, w) = battery(30., 30., 100., 0.1);
        assert!(v < open && v > battery(15., 30., 100., 0.1).0);
        assert!((v * i - 100.).abs() < 1e-10);
        assert!((w - 100. - 0.1 * i * i).abs() < 1e-10);
        assert_eq!(battery(30., 30., 100., 0.).0, open);
        assert_eq!(battery(30., 30., 1e6, 0.1).0, open / 2.);
        assert_eq!(battery(0., 30., 100., 0.1), (0., 0., 0.));
    }

    #[test]
    fn gps_holds_while_imu_updates() {
        let mut b = body();
        let mut s = [0.; 32];
        sample(&mut s, &b, [0.; 3], 7, 0., 12);
        assert_eq!(s[21..24], [0., 0., G]);
        assert_eq!(s[24..27], b.position);
        b.position[0] = 9.;
        b.velocity[0] = 1.;
        b.omega[2] = 2.;
        s[18] = 11.;
        sample(&mut s, &b, [0.; 3], 7, 0., 12);
        assert_eq!((s[21], s[24], s[29]), (120., 1., 2.));
        s[18] = 12.;
        sample(&mut s, &b, b.velocity, 7, 0., 12);
        assert_eq!(s[24..27], b.position);
    }

    #[test]
    fn sensor_offsets_drift_and_replay() {
        let b = body();
        let offset = |tick: u64| {
            let mut s = [0.; 32];
            s[18] = tick as f64;
            sample(&mut s, &b, b.velocity, 42, 1., 0);
            let white = observe(
                &b,
                b.velocity,
                1. / 120.,
                tick,
                42,
                scale([0.03, 0.2, 0.002], 0.7),
            );
            s[21] - white.specific_force[0]
        };
        let initial = offset(0);
        assert_ne!(initial, 0.);
        assert!((initial - offset(1)).abs() < 1e-8);
        assert_ne!(initial, offset(3600));
        assert_eq!(initial, offset(0));
    }
}
