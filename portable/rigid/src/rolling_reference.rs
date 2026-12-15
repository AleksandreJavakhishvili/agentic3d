//! Closed-form straight-line Coulomb slip and rolling on a stationary plane.
//! This reference never reads contact impulses or the integrated pose.
use crate::{
    dot,
    geometry::{add, cross, length, rotate, scale, sub, vec3, V},
};

struct State {
    p: V,
    v: V,
    w: V,
}
impl State {
    // f is the tangential contact force per unit mass. The contact arm
    // is -R n, with moment of inertia k m R² about the rolling axis.
    fn advance(&mut self, t: f64, g: V, n: V, f: V, kr: f64) {
        let a = add(g, f, 1.);
        self.p = add(add(self.p, self.v, t), a, t * t / 2.);
        self.v = add(self.v, a, t);
        self.w = add(self.w, cross(n, f), -t / kr);
    }
}

// Shared center layout with ballistic_v1. Words 10..16: plane normal,
// radius, friction, shape. Tail: initial spin and quaternion, measured v,w,
// reference v,w, errors and time when initial slip ends (-1 if never).
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() != 45 || !p[..19].iter().chain(&p[23..36]).all(|x| x.is_finite()) {
        return -1;
    }
    let (t, r, mu) = (p[0], p[13], p[14]);
    let mut state = State {
        p: vec3(&p[1..]),
        v: vec3(&p[4..]),
        w: vec3(&p[23..]),
    };
    let gravity = vec3(&p[7..]);
    let n = vec3(&p[10..]);
    let size = length(n);
    if size <= 1e-12 || !size.is_finite() || t < 0. || r <= 0. || mu < 0. {
        return -1;
    }
    let n = scale(n, 1. / size);
    let normal = -dot(&gravity, &n);
    if normal <= 0. || dot(&state.v, &n).abs() > 1e-7 {
        return -1;
    }
    let g = add(gravity, n, normal);
    let k = match p[15] {
        1. => 0.4,
        2. => {
            let axis = rotate(p[26..30].try_into().unwrap(), [0., 0., 1.]);
            if dot(&axis, &n).abs() > 1e-8
                || dot(&axis, &g).abs() > 1e-7
                || dot(&axis, &state.v).abs() > 1e-7
                || length(cross(axis, state.w)) > 1e-7
            {
                return -1;
            }
            0.5
        }
        _ => return -1,
    };
    state.v = add(state.v, n, -dot(&state.v, &n));
    let slip = add(state.v, cross(state.w, n), -r);
    let speed = length(slip);
    let limit = normal * mu;
    let factor = 1. + 1. / k;
    let mut transition = 0.;
    let downhill = length(g);
    if speed > 1e-8 {
        let direction = scale(slip, 1. / speed);
        // Non-collinear slip on a slope curves continuously.
        if length(cross(direction, g)) > 1e-8 * downhill.max(1.) {
            return -1;
        }
        let deceleration = factor * limit - dot(&direction, &g);
        transition = if deceleration > 0. {
            speed / deceleration
        } else {
            f64::INFINITY
        };
        state.advance(t.min(transition), g, n, scale(direction, -limit), k * r);
    }
    if t > transition {
        // Static friction cancels the slip acceleration if the cone permits
        // it. Otherwise slip begins again in the downhill direction.
        let f = if downhill > 0. {
            scale(g, -(1. / factor).min(limit / downhill))
        } else {
            [0.; 3]
        };
        state.advance(t - transition, g, n, f, k * r);
    }
    p[19..22].copy_from_slice(&state.p);
    p[22] = length(sub(state.p, vec3(&p[16..])));
    p[36..39].copy_from_slice(&state.v);
    p[39..42].copy_from_slice(&state.w);
    p[42] = length(sub(state.v, vec3(&p[30..])));
    p[43] = length(sub(state.w, vec3(&p[33..])));
    p[44] = if transition.is_finite() {
        transition
    } else {
        -1.
    };
    if p.iter().all(|x| x.is_finite()) {
        0
    } else {
        -1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sphere() -> [f64; 45] {
        let mut p = [0.; 45];
        p[4] = 7.;
        p[9] = -10.;
        p[12] = 1.;
        p[13] = 2.;
        p[14] = 0.2;
        p[15] = 1.;
        p[29] = 1.;
        p
    }
    #[test]
    fn horizontal_slide_then_roll() {
        for (t, x, v, w) in [(0.5, 3.25, 6., 1.25), (1., 6., 5., 2.5), (2., 11., 5., 2.5)] {
            let mut p = sphere();
            p[0] = t;
            assert_eq!(run(&mut p), 0);
            assert_eq!([p[19], p[36], p[40], p[44]], [x, v, w, 1.]);
        }
    }
    #[test]
    fn insufficient_static_friction_reverses_uphill_slip() {
        let mut p = sphere();
        p[7] = 14.;
        p[4] = -21.;
        p[0] = 2.;
        assert_eq!(run(&mut p), 0);
        assert_eq!([p[36], p[40], p[44]], [7., 0., 1.]);
        p[8] = 1.;
        assert_eq!(run(&mut p), -1);
    }
}
