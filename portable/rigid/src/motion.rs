//! Free rigid motion. Static properties precede per-step state in the batch.
//! Matrices are column-major, orientations are unit quaternions (x,y,z,w).
use super::{dot, LIMIT};
pub(super) mod path;
type V = [f64; 3];
type Q = [f64; 4];
const PROPS: usize = 22;
const STATE: usize = 26;

fn vec3(p: &[f64]) -> V {
    [p[0], p[1], p[2]]
}
fn add(v: V, a: V, scale: f64) -> V {
    std::array::from_fn(|i| v[i] + a[i] * scale)
}
fn rotate([x, y, z, w]: Q, [a, b, c]: V) -> V {
    let (u, v, t) = (
        2. * (y * c - z * b),
        2. * (z * a - x * c),
        2. * (x * b - y * a),
    );
    [
        a + w * u + y * t - z * v,
        b + w * v + z * u - x * t,
        c + w * t + x * v - y * u,
    ]
}
fn local([x, y, z, w]: Q, v: V) -> V {
    rotate([-x, -y, -z, w], v)
}
fn turn(q: Q, spin: V, h: f64) -> Q {
    let speed = dot(&spin, &spin).sqrt();
    if speed == 0. {
        return q;
    }
    let angle = speed * h * 0.5;
    let (s, w) = libm::sincos(angle);
    let inv = 1. / speed;
    let [x, y, z] = spin.map(|k| k * inv * s);
    multiply([x, y, z, w], q)
}
fn normalize(q: Q) -> Q {
    let inv = 1. / (dot(&q, &q) + q[3] * q[3]).sqrt();
    q.map(|x| x * inv)
}
fn multiply([x, y, z, w]: Q, [a, b, c, d]: Q) -> Q {
    [
        x * d + w * a + y * c - z * b,
        y * d + w * b + z * a - x * c,
        z * d + w * c + x * b - y * a,
        w * d - x * a - y * b - z * c,
    ]
}
fn tensor(p: &[f64], v: V, inverse: bool) -> V {
    if p[0] == 2. {
        let m = &p[if inverse { 13 } else { 4 }..];
        std::array::from_fn(|i| m[i] * v[0] + m[i + 3] * v[1] + m[i + 6] * v[2])
    } else if inverse {
        std::array::from_fn(|i| v[i] * p[4 + i])
    } else {
        std::array::from_fn(|i| v[i] / p[4 + i])
    }
}
fn step(p: &[f64], s: &mut [f64], h: f64) {
    if s[0] == 0. {
        return;
    }
    let v = vec3(&s[4..]);
    let acc = vec3(&s[14..]);
    let moment = vec3(&s[17..]);
    let travel = add(v.map(|x| x * h), acc, h * h * 0.5);
    for i in 0..3 {
        s[1 + i] += travel[i]
    }
    s[4..7].copy_from_slice(&add(v, acc, h));
    s[20..23].copy_from_slice(&travel);

    // Fully locked rotation still translates under off-center forces.
    if p[0] == 3. {
        s[7..10].fill(0.);
        s[23..26].fill(0.);
        return;
    }
    let axis = vec3(&p[1..]);
    let locked = axis != [0.; 3];
    let kick = |q, spin| {
        if moment == [0.; 3] {
            return spin;
        }
        let acceleration = if locked {
            let u = local(q, axis);
            let scale = dot(&axis, &moment) / dot(&u, &tensor(p, u, false));
            axis.map(|a| a * scale)
        } else {
            rotate(q, tensor(p, local(q, moment), true))
        };
        add(spin, acceleration, h / 2.)
    };
    let mut q: Q = s[10..14].try_into().unwrap();
    let mut spin = kick(q, vec3(&s[7..]));
    let mut applied = spin;
    if spin != [0.; 3] {
        // Integrate on the full arc, even for turns greater than pi.
        let momentum = if p[0] == 1. || locked {
            None
        } else {
            let l = rotate(q, tensor(p, local(q, spin), false));
            let mid = turn(q, spin, h / 2.);
            applied = rotate(mid, tensor(p, local(mid, l), true));
            Some(l)
        };
        q = normalize(turn(q, applied, h));
        if let Some(l) = momentum {
            spin = rotate(q, tensor(p, local(q, l), true))
        }
    }
    s[7..10].copy_from_slice(&kick(q, spin));
    s[10..14].copy_from_slice(&q);
    s[23..26].copy_from_slice(&applied);
}
pub fn run(packet: &mut [f64]) -> i32 {
    let Some((&mut h, data)) = packet.split_first_mut() else {
        return -1;
    };
    let n = data.len() / (PROPS + STATE);
    if n > LIMIT
        || n * (PROPS + STATE) != data.len()
        || !h.is_finite()
        || h < 0.
        || !data.iter().all(|x| x.is_finite())
    {
        return -1;
    }
    let (props, state) = data.split_at_mut(n * PROPS);
    for (p, s) in props.chunks_exact(PROPS).zip(state.chunks_exact_mut(STATE)) {
        if !matches!(p[0], 0. | 1. | 2. | 3.) || (p[0] < 2. && p[4..7].iter().any(|x| *x <= 0.)) {
            return -1;
        }
        step(p, s, h)
    }
    if state.iter().all(|x| x.is_finite()) {
        0
    } else {
        -1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ballistic_and_axial_loads() {
        let mut packet = [0.; 1 + PROPS + STATE];
        packet[0] = 0.5;
        packet[4] = 1.; // only z spin
        packet[5..8].copy_from_slice(&[1., 1., 0.25]);
        let state = &mut packet[1 + PROPS..];
        state[0] = 1.;
        state[13] = 1.;
        state[6] = 3.;
        state[16] = -10.;
        state[17] = 100.;
        state[19] = 8.;
        assert_eq!(run(&mut packet), 0);
        let s = &packet[1 + PROPS..];
        assert_eq!(s[3], 0.25);
        assert_eq!(s[6], -2.);
        assert_eq!(&s[7..10], &[0., 0., 1.]);
        assert_eq!(&s[23..26], &[0., 0., 0.5]);
        assert!((s[12] - 0.125f64.sin()).abs() < 1e-15);
        assert_eq!(run(&mut packet[..20]), -1);
    }
}
