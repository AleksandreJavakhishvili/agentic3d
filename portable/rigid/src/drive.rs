//! Integrate v' = load + clamp(damping * (target - v), -cap, cap).
//! Constant loads give at most two saturated phases around a free phase.
pub struct Drive {
    pub leading: f64,
    pub trailing: f64,
    pub impulse: f64,
    pub drift: f64,
}
pub fn integrate(h: f64, error: f64, damping: f64, load: f64, cap: f64) -> Drive {
    let mut demand = damping * error;
    let mut leading = 0.;
    let mut trailing = 0.;
    let mut delta = 0.;
    let mut distance = 0.;
    if demand.abs() >= cap {
        let effort = cap.copysign(demand);
        let acceleration = load + effort;
        leading = if effort * acceleration > 0. {
            h.min((demand - effort) / (damping * acceleration))
        } else {
            h
        };
        delta = leading * acceleration;
        distance = leading * (delta / 2.);
        demand = effort;
    }
    let remaining = h - leading;
    if remaining > 0. {
        let acceleration = demand + load;
        let end = -cap.copysign(load);
        let duration = if load.abs() > cap {
            remaining.min(libm::log1p((demand - end) / (load + end)) / damping)
        } else {
            remaining
        };
        let z = damping * duration;
        let response = -libm::expm1(-z);
        let mean = if z < 1e-4 {
            0.5 - z / 6. + z * z / 24.
        } else {
            (z - response) / (z * z)
        };
        distance += duration * (delta + acceleration * duration * mean);
        delta += acceleration
            * if z != 0. {
                response / damping
            } else {
                duration
            };
        trailing = remaining - duration;
        if trailing > 0. {
            let kick = trailing * (load + end);
            distance += trailing * (delta + kick / 2.);
            delta += kick;
        }
    }
    let limit = cap * h;
    let external = load * h;
    Drive {
        leading,
        trailing,
        impulse: (delta - external).clamp(-limit, limit),
        drift: (distance / h - external / 2.).clamp(-limit / 2., limit / 2.),
    }
}
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() != 9 || !p[..5].iter().all(|x| x.is_finite()) || p[0] <= 0. || p[2] < 0. || p[4] < 0.
    {
        return -1;
    }
    let d = integrate(p[0], p[1], p[2], p[3], p[4]);
    p[5..].copy_from_slice(&[d.leading, d.trailing, d.impulse, d.drift]);
    if p[5..].iter().all(|x| x.is_finite()) {
        0
    } else {
        -1
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn two_caps_and_free_damping() {
        let mut p = [0.4, 1., 10., 8., 4., 0., 0., 0., 0.];
        assert_eq!(run(&mut p), 0);
        assert!((p[5] - 0.05).abs() < 1e-14);
        assert!((p[6] - (0.35 - libm::log(3.) / 10.)).abs() < 1e-14);
        let d = integrate(1., 1., 1., 0., 10.);
        assert!((d.impulse - (1. - libm::exp(-1.))).abs() < 1e-14);
        assert!((d.drift - libm::exp(-1.)).abs() < 1e-14);
        p[4] = -1.;
        assert_eq!(run(&mut p), -1);
    }
}
