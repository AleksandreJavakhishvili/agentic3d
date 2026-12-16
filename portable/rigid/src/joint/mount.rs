//! Prepare one moving mount. Keep the six velocity rows contiguous for
//! transfer to the sweeps. Error and kind pairs follow the row buffer.
use super::ROW;
use crate::geometry::{
    add, cross, dot, length, multiply, normalized, rotate, scale, sub, vec3, Q, V,
};
use crate::motion::{torque, PROPS};

const BODY: usize = PROPS + 18;
const HEADER: usize = 15;
const CAPACITY: usize = 6;
const X: V = [1., 0., 0.];
const ZERO: V = [0.; 3];
const INVALID: i32 = -1;
const SINGULAR: i32 = -2;
const SPIN_CONFLICT: i32 = -3;
const BLOCKED: i32 = -4;

struct End<'a> {
    props: &'a [f64],
    mass_inv: f64,
    q: Q,
    pos: V,
    spin: V,
    arm: V,
    mount: Q,
}
impl<'a> End<'a> {
    fn read(p: &'a [f64]) -> Result<Self, i32> {
        let q: Q = p[23..27].try_into().unwrap();
        let frame: Q = p[36..40].try_into().unwrap();
        if !matches!(p[0], 0. | 1. | 2. | 3.) || p[22] < 0. || q == [0.; 4] || frame == [0.; 4] {
            return Err(INVALID);
        }
        Ok(Self {
            props: &p[..PROPS],
            mass_inv: p[22],
            q,
            pos: vec3(&p[27..]),
            spin: vec3(&p[30..]),
            arm: rotate(q, vec3(&p[33..])),
            mount: multiply(q, frame),
        })
    }
    fn axis(&self) -> V {
        vec3(&self.props[1..])
    }
    fn free(&self) -> bool {
        self.mass_inv != 0. && self.props[0] != 3. && self.axis() == ZERO
    }
    fn response(&self, moment: V) -> V {
        if self.mass_inv == 0. {
            ZERO
        } else {
            torque(self.props, self.q, moment)
        }
    }
}

pub(super) fn project(r: &[f64], v: &[f64], mass: f64) -> f64 {
    dot(r, v) * mass + dot(&r[3..], &v[3..]) + dot(&r[6..], &v[6..])
}

// Modified Gram-Schmidt in the inverse mass metric. Repeat after a
// tenfold loss in norm to resolve near cancellation at long lever arms.
fn orthogonalize(r: &mut [f64], prior: &[f64], mass: f64) -> Result<(), i32> {
    let free = project(r, &r[9..], mass);
    for _ in 0..2 {
        for old in prior.chunks_exact(ROW) {
            let amount = -project(old, &r[9..], mass) / old[18];
            for k in 9..ROW {
                if k != 18 {
                    r[k] += old[k] * amount
                }
            }
        }
        r[18] = project(r, &r[9..], mass);
        if r[18] >= free * 0.01 {
            break;
        }
    }
    if r[18] <= 0. || !r.iter().all(|x| x.is_finite()) {
        return Err(SINGULAR);
    }
    Ok(())
}

// Twice the vector part of the shortest swing from local X. At the
// antipode use the same deterministic perpendicular as the scene tools.
fn swing(q: Q) -> V {
    let to = rotate(q, X);
    let w = to[0] + 1.;
    if w < 1e-8 {
        return [0., 2., 0.];
    }
    let v = cross(X, to);
    let inv = 1. / (dot(&v, &v) + w * w).sqrt();
    scale(scale(v, inv), 2.)
}

fn build(kind: f64, a: End, b: End, out: &mut [f64]) -> Result<(), i32> {
    let (ball, hinge, slider) = (kind == 0., kind == 2., kind == 3.);
    let [x, y, z, w] = a.mount;
    let relative = multiply([-x, -y, -z, w], b.mount);
    let delta = sub(sub(add(b.pos, b.arm, 1.), a.pos), a.arm);
    // A slider's rotating axis acts at B's anchor even after travel.
    let arm = if slider { add(a.arm, delta, 1.) } else { a.arm };
    let axes = [X, [0., 1., 0.], [0., 0., 1.]].map(|v| rotate(a.mount, v));
    let (header, rows) = out.split_at_mut(HEADER);
    header[..3].copy_from_slice(&arm);
    header[3..6].copy_from_slice(&b.arm);
    header[6..9].copy_from_slice(&axes[0]);
    header[9..13].copy_from_slice(&relative);
    header[13] = dot(&delta, &axes[0]);
    let (rows, errors) = rows.split_at_mut(CAPACITY * ROW);
    let mut count = 0;
    let mut row = |axis: V, angular: bool, error: f64| -> Result<(), i32> {
        let (prior, next) = rows.split_at_mut(count * ROW);
        let r = &mut next[..ROW];
        let (linear, first, second, couple) = if angular {
            (ZERO, scale(axis, -1.), axis, axis)
        } else {
            (axis, cross(axis, arm), cross(b.arm, axis), ZERO)
        };
        for (dest, v) in r[..18].chunks_exact_mut(3).zip([
            linear,
            first,
            second,
            linear,
            a.response(first),
            b.response(second),
        ]) {
            dest.copy_from_slice(&v)
        }
        r[19..22].copy_from_slice(&couple);
        if !error.is_finite() {
            return Err(INVALID);
        }
        errors[count * 2] = error;
        errors[count * 2 + 1] = angular as u8 as f64;
        orthogonalize(r, prior, a.mass_inv + b.mass_inv)?;
        count += 1;
        Ok(())
    };
    for &axis in &axes[slider as usize..] {
        row(axis, false, dot(&delta, &axis))?
    }
    if !ball {
        let rotation = if hinge {
            swing(relative)
        } else {
            scale(vec3(&relative), if relative[3] < 0. { -2. } else { 2. })
        };
        if a.free() || b.free() {
            for i in hinge as usize..3 {
                row(axes[i], true, rotation[i])?
            }
        } else {
            let mut dirs = [ZERO; 2];
            let mut n = 0;
            for axis in [a.axis(), b.axis()] {
                if axis != ZERO && !dirs[..n].contains(&axis) {
                    dirs[n] = axis;
                    n += 1;
                }
            }
            let unsupported = |v: V| {
                dirs[..n]
                    .iter()
                    .fold(v, |u, &axis| add(u, axis, -dot(&axis, &v)))
            };
            let world = rotate(a.mount, rotation);
            if length(unsupported(sub(b.spin, a.spin))) > 1e-9 || length(unsupported(world)) > 1e-8
            {
                return Err(SPIN_CONFLICT);
            }
            if hinge {
                if length(unsupported(axes[0])) > 1e-10 {
                    return Err(BLOCKED);
                }
                if n == 2 {
                    let normal = normalized(cross(cross(dirs[0], dirs[1]), axes[0]));
                    row(normal, true, dot(&normal, &world))?
                }
            } else {
                for &axis in &dirs[..n] {
                    row(axis, true, dot(&axis, &world))?
                }
            }
        }
    }
    if slider || hinge {
        row(axes[0], hinge, 0.)?
    }
    header[14] = (count - (slider || hinge) as usize) as f64;
    if !header.iter().all(|x| x.is_finite()) {
        return Err(INVALID);
    }
    Ok(())
}

pub(crate) fn run(p: &mut [f64]) -> i32 {
    const INPUT: usize = 1 + 2 * BODY;
    let mut result = [0.; HEADER + CAPACITY * (ROW + 2)];
    if p.len() != INPUT + result.len()
        || !matches!(p[0], 0. | 1. | 2. | 3.)
        || !p[..INPUT].iter().all(|v| v.is_finite())
    {
        return INVALID;
    }
    let mut prep = || {
        build(
            p[0],
            End::read(&p[1..1 + BODY])?,
            End::read(&p[1 + BODY..INPUT])?,
            &mut result,
        )
    };
    match prep() {
        Ok(()) => {
            p[INPUT..].copy_from_slice(&result);
            0
        }
        Err(code) => code,
    }
}

fn hinge(x: f64, w: f64) -> f64 {
    if x == 0. {
        0.
    } else if w == 0. {
        std::f64::consts::PI
    } else {
        2. * libm::atan2(if w < 0. { -x } else { x }, w.abs())
    }
}

pub(super) fn coordinate(geom: &[f64]) -> f64 {
    match geom[0] {
        2. => hinge(geom[90], geom[93]),
        3. => geom[94],
        _ => 0.,
    }
}

// v2 retains v1 geometry and appends the active scalar coordinate,
// squared linear gap and eligibility for drift correction.
pub(crate) fn run_v2(p: &mut [f64]) -> i32 {
    if p.len() != 243 {
        return INVALID;
    }
    let code = run(&mut p[..240]);
    if code != 0 {
        return code;
    }
    let mut gap = 0.;
    let mut aligned = true;
    for r in p[228..].chunks_exact(2).take(p[95] as usize) {
        aligned &= r[0].abs() < 1e-6;
        if r[1] == 0. {
            gap += r[0] * r[0];
        }
    }
    p[240] = coordinate(p);
    p[241] = gap;
    p[242] = aligned as u8 as f64;
    if gap.is_finite() {
        0
    } else {
        INVALID
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swing_ignores_twist_and_is_invariant_to_quaternion_sign() {
        let h = std::f64::consts::FRAC_1_SQRT_2;
        assert_eq!(swing([h, 0., 0., h]), ZERO);
        assert_eq!(swing([0., 0., 1., 0.]), [0., 2., 0.]);
        let q = multiply([0., h, 0., h], [h, 0., 0., h]);
        let v = swing(q);
        assert_eq!(swing(q.map(|x| -x)), v);
        assert!(length(sub(v, [0., 2. * h, 0.])) < 1e-14);
    }

    #[test]
    fn general_inertia_and_world_lock_use_the_permitted_moment() {
        let mut body = [0.; BODY];
        body[0] = 2.;
        body[1] = 1.;
        // Rotating 90 degrees around Z puts the local Y axis along world -X.
        // Off-diagonal entries make the unconstrained inverse projection differ.
        let h = std::f64::consts::FRAC_1_SQRT_2;
        body[4..13].copy_from_slice(&[4., 1., 0., 1., 3., 0., 0., 0., 2.]);
        body[13..22].copy_from_slice(&[
            3. / 11.,
            -1. / 11.,
            0.,
            -1. / 11.,
            4. / 11.,
            0.,
            0.,
            0.,
            0.5,
        ]);
        body[22] = 1.;
        body[23..27].copy_from_slice(&[0., 0., h, h]);
        body[39] = 1.;
        let end = End::read(&body).unwrap();
        assert!(length(sub(end.response([3., 2., 1.]), X)) < 1e-14);
        assert_eq!(end.response([0., 2., 1.]), ZERO);
    }
    #[test]
    fn twist_uses_the_same_branch_for_either_quaternion_sign() {
        assert_eq!(hinge(0., 0.), 0.);
        assert_eq!(hinge(-1., 0.), std::f64::consts::PI);
        for angle in [-3.1_f64, -1., -1e-10, 0., 0.25, 2.9] {
            let (x, w) = (angle / 2.).sin_cos();
            assert_eq!(hinge(x, w), hinge(-x, -w));
            assert!((hinge(x, w) - angle).abs() < 1e-14);
        }
    }
}
