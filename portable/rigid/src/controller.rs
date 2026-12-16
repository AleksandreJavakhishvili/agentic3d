//! Top-down velocity servo. Use measured displacement over the previous
//! whole tick so contact corrections and substeps affect every host equally.
#[derive(Clone, Copy)]
pub struct Controller {
    pub speed: f64,
    pub response: f64,
    pub mass: f64,
}

impl Controller {
    pub fn impulse(
        self,
        dt: f64,
        axes: [f64; 2],
        velocity: [f64; 2],
    ) -> Result<[f64; 3], &'static str> {
        if ![dt, self.speed, self.response, self.mass]
            .iter()
            .all(|v| v.is_finite() && *v > 0.)
            || !axes.iter().all(|v| v.abs() <= 1.)
            || !velocity.iter().all(|v| v.is_finite())
        {
            return Err("Invalid directional controller");
        }
        let speed = self.speed / libm::hypot(axes[0], axes[1]).max(1.);
        let gain = self.mass * -libm::expm1(-dt * self.response);
        let mut result = [0.; 3];
        for i in 0..2 {
            result[i] = (axes[i] * speed - velocity[i]) * gain;
            if !result[i].is_finite() {
                return Err("Controller impulse overflow");
            }
        }
        Ok(result)
    }
}

// dt, x, y followed by rows [speed, response, mass, vx, vy].
// Replace vx, vy with the impulse. Caller discards the batch on error.
pub(crate) fn run(p: &mut [f64]) -> i32 {
    if p.len() < 3 || (p.len() - 3) % 5 != 0 {
        return -1;
    }
    let (header, rows) = p.split_at_mut(3);
    for r in rows.chunks_exact_mut(5) {
        let c = Controller {
            speed: r[0],
            response: r[1],
            mass: r[2],
        };
        let Ok(delta) = c.impulse(header[0], [header[1], header[2]], [r[3], r[4]]) else {
            return -1;
        };
        r[3..].copy_from_slice(&delta[..2]);
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn diagonal_and_analog() {
        let c = Controller {
            speed: 10.,
            response: 1.,
            mass: 2.,
        };
        let h = std::f64::consts::LN_2;
        let [x, y, z] = c.impulse(h, [1., -1.], [0.; 2]).unwrap();
        assert!((x.hypot(y) - 10.).abs() < 1e-12 && x == -y && z == 0.);
        assert_eq!(c.impulse(h, [0.5, 0.], [1., -2.]).unwrap(), [4., 2., 0.]);
        assert!(c.impulse(h, [1.1, 0.], [0.; 2]).is_err());
        assert!(c.impulse(1e-20, [1., 0.], [0.; 2]).unwrap()[0] > 0.);
    }
    #[test]
    fn batch_brakes_by_mass() {
        let mut p = [
            std::f64::consts::LN_2,
            0.,
            0.,
            10.,
            1.,
            2.,
            1.,
            2.,
            10.,
            1.,
            4.,
            1.,
            2.,
        ];
        assert_eq!(run(&mut p), 0);
        assert_eq!(&p[6..8], &[-1., -2.]);
        assert_eq!(&p[11..], &[-2., -4.]);
        assert_eq!(run(&mut p[..12]), -1);
    }
}
