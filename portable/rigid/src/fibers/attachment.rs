//! Minimum-energy recoil for layers sharing a carrier. Accumulate in
//! layer order, solve about the combined center, then update each layer.
//! Node velocities are displacements per substep until impulse readout.
use super::{write, JOINT, STRIDE, TIP};
use crate::geometry::{add, cross, scale, sub, vec3, V};
pub(super) const SIZE: usize = 45;
type Matrix = [f64; 9]; // column major
fn mul(m: &Matrix, v: V) -> V {
    std::array::from_fn(|i| m[i] * v[0] + m[3 + i] * v[1] + m[6 + i] * v[2])
}
fn inertia(inv: V, q: &[f64]) -> Matrix {
    let (x, y, z, w) = (q[0], q[1], q[2], q[3]);
    let (a, b, c) = (x + x, y + y, z + z);
    let rotation = [
        1. - (y * b + z * c),
        x * b + w * c,
        x * c - w * b,
        x * b - w * c,
        1. - (x * a + z * c),
        y * c + w * a,
        x * c + w * b,
        y * c - w * a,
        1. - (x * a + y * b),
    ];
    // R diag(I) R^T. Keep the intermediate product rounded separately.
    let diagonal = inv.map(|v| 1. / v);
    let weighted: Matrix = std::array::from_fn(|k| rotation[k] * diagonal[k / 3]);
    std::array::from_fn(|k| {
        let (i, j) = (k % 3, k / 3);
        weighted[i] * rotation[j]
            + weighted[i + 3] * rotation[j + 3]
            + weighted[i + 6] * rotation[j + 6]
    })
}
fn add_point(m: &mut Matrix, [x, y, z]: V, mass: f64) {
    m[0] += mass * (y * y + z * z);
    m[4] += mass * (x * x + z * z);
    m[8] += mass * (x * x + y * y);
    m[1] -= mass * x * y;
    m[2] -= mass * x * z;
    m[5] -= mass * y * z;
    m[3] = m[1];
    m[6] = m[2];
    m[7] = m[5];
}
fn spin(m: &Matrix, angular: V, axis: f64) -> Option<V> {
    if axis == 0. {
        return Some([0.; 3]);
    }
    if axis > 0. {
        let k = axis as usize - 1;
        let mut result = [0.; 3];
        result[k] = angular[k] / m[k * 4];
        return Some(result);
    }
    let [a, d, g, b, e, h, c, f, i] = *m;
    let adj = [
        i * e - h * f,
        g * f - i * d,
        h * d - g * e,
        h * c - i * b,
        i * a - g * c,
        g * b - h * a,
        f * b - e * c,
        d * c - f * a,
        e * a - d * b,
    ];
    let det = a * adj[0] + d * adj[3] + g * adj[6];
    if det <= 0. || !det.is_finite() {
        return None;
    }
    let inv = 1. / det;
    Some(mul(&adj.map(|x| x * inv), angular))
}

struct Balance {
    total: f64,
    center: V,
    linear: V,
    angular: V,
    tensor: Matrix,
}
impl Balance {
    fn read(p: &[f64], first: bool) -> Self {
        if first {
            Self {
                total: p[1],
                center: [0.; 3],
                linear: [0.; 3],
                angular: [0.; 3],
                tensor: if p[1] > 0. {
                    inertia(vec3(&p[3..]), &p[9..])
                } else {
                    [0.; 9]
                },
            }
        } else {
            Self {
                total: p[20],
                center: vec3(&p[21..]),
                linear: vec3(&p[24..]),
                angular: vec3(&p[27..]),
                tensor: std::array::from_fn(|i| p[30 + i]),
            }
        }
    }
    fn finish(&mut self, axis: f64) -> Option<()> {
        let inv = 1. / self.total;
        self.center = scale(self.center, inv);
        add_point(&mut self.tensor, self.center, -self.total);
        self.angular = spin(
            &self.tensor,
            sub(self.angular, cross(self.center, self.linear)),
            axis,
        )?;
        self.linear = sub(scale(self.linear, inv), cross(self.angular, self.center));
        Some(())
    }
    fn store(&self, p: &mut [f64]) {
        p[20] = self.total;
        write(p, 21, self.center);
        write(p, 24, self.linear);
        write(p, 27, self.angular);
        p[30..39].copy_from_slice(&self.tensor);
    }
}
// Node mass, carrier mass (zero for prescribed motion), spin axis
// (-1 free, 0 locked, 1..3 world axes), inverse principal moments,
// origin, orientation, drift, gravity step, first/last bits, balance(19),
// linear and angular impulse(6). Mesh scratch is idle between capture
// and application, so reuse its first six slots per strand.
pub(super) fn run(
    mode: usize,
    dt: f64,
    p: &mut [f64],
    data: &mut [f64],
    vel: &mut [f64],
    scratch: &mut [f64],
) -> i32 {
    if p.len() != SIZE
        || !p[..39].iter().all(|v| v.is_finite())
        || p[0] <= 0.
        || p[1] < 0.
        || (p[1] > 0. && p[3..6].iter().any(|x| *x <= 0.))
        || !matches!(p[2], -1. | 0. | 1. | 2. | 3.)
        || !matches!(p[19], 0. | 1. | 2. | 3.)
    {
        return -1;
    }
    let (mass, dynamic) = (p[0], p[1] > 0.);
    let position = vec3(&p[6..]);
    let drift = vec3(&p[13..]);
    let gravity = vec3(&p[16..]);
    let bits = p[19] as usize;
    let mut balance = Balance::read(p, mode == 8 && bits & 1 != 0);
    let mut push = [0.; 3];
    let mut torque = [0.; 3];
    let mut k = 0;
    for row in data.chunks_exact_mut(STRIDE) {
        for i in [JOINT, TIP] {
            let point = vec3(&row[i..]);
            let old = vec3(&row[i + 3..]);
            let arm = sub(point, position);
            match mode {
                7 => write(scratch, k, add(sub(point, old), gravity, 1.)),
                8 => {
                    let delta = sub(add(sub(point, old), drift, 1.), vec3(&scratch[k..]));
                    write(scratch, k, delta);
                    if dynamic {
                        balance.center = add(balance.center, arm, mass);
                        add_point(&mut balance.tensor, arm, mass);
                        balance.linear = add(balance.linear, delta, -mass);
                        balance.angular = add(balance.angular, cross(arm, delta), -mass);
                    }
                }
                9 => {
                    let correction = add(cross(balance.angular, arm), balance.linear, 1.);
                    let impulse = scale(add(vec3(&scratch[k..]), correction, 1.), -mass / dt);
                    push = add(push, impulse, 1.);
                    torque = add(torque, cross(arm, impulse), 1.);
                    let history = sub(old, add(correction, drift, 1.));
                    write(row, i + 3, history);
                    if !vel.is_empty() {
                        write(vel, k, sub(point, history))
                    }
                }
                _ => return -1,
            }
            k += 3;
        }
    }
    if mode == 8 {
        balance.total += mass * k as f64 / 3.;
        if dynamic && bits & 2 != 0 && balance.finish(p[2]).is_none() {
            return -1;
        }
        balance.store(p)
    } else if mode == 9 {
        write(p, 39, push);
        write(p, 42, torque);
    }
    if p[20..].iter().all(|x| x.is_finite()) {
        0
    } else {
        -1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rotated_inertia_obeys_axis_constraints() {
        let theta = 0.37_f64;
        let tensor = inertia([0.5, 0.25, 0.125], &[0., 0., theta.sin(), theta.cos()]);
        let expected = [0.25, -2., 3.];
        let torque = mul(&tensor, expected);
        let free = spin(&tensor, torque, -1.).unwrap();
        assert!(crate::geometry::length(sub(free, expected)) < 1e-14);
        assert_eq!(spin(&tensor, torque, 0.), Some([0.; 3]));
        let x = spin(&tensor, torque, 1.).unwrap();
        assert_eq!(x, [torque[0] / tensor[0], 0., 0.]);
        assert!(spin(&[0.; 9], torque, -1.).is_none());
    }
}
