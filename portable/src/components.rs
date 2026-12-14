//! Shared simulation components. All quantities use SI units except stored watt-hours.
use super::dynamics::{add, inverse_rotate, scale, Body, G, V};
// Stateless SplitMix64 samples allow replay from any saved tick.
fn noise(seed: u64, tick: u64, channel: u64) -> f64 {
    let key = tick.wrapping_mul(16).wrapping_add(channel + 1);
    let mut x = seed.wrapping_add(key.wrapping_mul(0x9e3779b97f4a7c15));
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d049bb133111eb);
    ((x ^ (x >> 31)) >> 11) as f64 / (1u64 << 52) as f64 - 1.0
}

/// Smooth gusts with a deterministic sample every simulated second.
pub fn wind(base: V, amplitude: f64, seed: u64, tick: u64, hz: u32) -> V {
    let hz = u64::from(hz.max(1));
    let t = (tick % hz) as f64 / hz as f64;
    let f = t * t * (3. - 2. * t);
    std::array::from_fn(|i| {
        let sample = |second| noise(seed, second, 9 + i as u64);
        base[i] + amplitude * ((1. - f) * sample(tick / hz) + f * sample(tick / hz + 1))
    })
}

pub struct Readings {
    pub specific_force: V,
    pub local_position: V,
    pub angular_rate: V,
}

/// Body-frame accelerometer and gyro plus a local position fix. Noise is bounded and uniform.
pub fn observe(b: &Body, previous: V, dt: f64, tick: u64, seed: u64, noise_bounds: V) -> Readings {
    let acceleration = scale(add(b.velocity, scale(previous, -1.)), 1. / dt);
    let specific = inverse_rotate(b.orientation, add(acceleration, [0., 0., G]));
    let sample = |values: V, k: usize| {
        std::array::from_fn(|i| values[i] + noise_bounds[k] * noise(seed, tick, (k * 3 + i) as u64))
    };
    Readings {
        specific_force: sample(specific, 0),
        local_position: sample(b.position, 1),
        angular_rate: sample(b.omega, 2),
    }
}

pub fn actuator(actual: f64, demand: f64, lag: f64, dt: f64) -> f64 {
    actual + (demand - actual) * (dt / (lag + dt))
}

pub fn remaining_wh(charge: f64, watts: f64, dt: f64) -> f64 {
    (charge - watts * dt / 3600.).max(0.)
}
