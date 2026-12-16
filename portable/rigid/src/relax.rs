//! Sequential projected impulses for independent rigid contact groups.
//! The caller submits all iterations together, including optional normal preload.
use super::dot;
pub mod coupled;
pub mod independent;
pub(crate) mod refinement;
pub mod vehicle;

// Common axis-aligned contact frames in stacks. Only specialize a
// complete batch if every omitted coefficient is exactly zero.
#[derive(Clone, Copy)]
struct Sparse {
    linear: usize,
    angular: usize,
}
type Pattern = [Sparse; 3];
const fn basis(n: usize, u: usize, v: usize) -> Pattern {
    [
        Sparse {
            linear: n,
            angular: 0,
        },
        Sparse {
            linear: u,
            angular: v,
        },
        Sparse {
            linear: v,
            angular: u,
        },
    ]
}
fn matches(row: &[f64], pattern: Pattern) -> bool {
    if row[7..19] != [0.; 12] {
        return false;
    }
    for (axis, sparse) in row.chunks_exact(22).zip(pattern) {
        for k in 0..3 {
            if k != sparse.linear && axis[4 + k] != 0. {
                return false;
            }
            if k != sparse.angular
                && (axis[7 + k] != 0.
                    || axis[10 + k] != 0.
                    || axis[13 + k] != 0.
                    || axis[16 + k] != 0.)
            {
                return false;
            }
        }
    }
    true
}
#[inline(always)]
fn speed(indices: Option<Sparse>, row: &[f64], a: &[f64], b: &[f64]) -> f64 {
    if let Some(Sparse {
        linear: l,
        angular: k,
    }) = indices
    {
        return a[l] * row[4 + l] - b[l] * row[4 + l] + a[k + 3] * row[7 + k]
            - b[k + 3] * row[10 + k];
    }
    dot(a, &row[4..]) - dot(b, &row[4..]) + dot(&a[3..], &row[7..]) - dot(&b[3..], &row[10..])
}
#[inline(always)]
fn apply(indices: Option<Sparse>, body: &mut [f64], row: &[f64], side: usize, load: f64) {
    let dv = load * row[side + 2];
    if let Some(Sparse {
        linear: l,
        angular: k,
    }) = indices
    {
        body[l] += row[4 + l] * dv;
        body[3 + k] += row[13 + 3 * side + k] * load;
        return;
    }
    for k in 0..3 {
        body[k] += row[4 + k] * dv;
        body[3 + k] += row[13 + 3 * side + k] * load;
    }
}
#[inline(always)]
fn endpoints<'a>(row: &[f64], bodies: &'a mut [f64]) -> (&'a mut [f64], &'a mut [f64]) {
    let a = 6 * (row[0] as usize - 1);
    let b = 6 * (row[1] as usize - 1);
    // Split once so the compiler knows writes to either endpoint
    // cannot affect the other endpoint.
    if a < b {
        let (lo, hi) = bodies.split_at_mut(b);
        (&mut lo[a..a + 6], &mut hi[..6])
    } else {
        let (lo, hi) = bodies.split_at_mut(a);
        (&mut hi[..6], &mut lo[b..b + 6])
    }
}
// A sliding contact may have nonzero speed at the Coulomb disk edge.
// Check the fixed point of the projected impulse, including possible lift-off.
pub(super) fn unresolved(row: &[f64], loads: &[f64], bodies: &[f64]) -> bool {
    let a = &bodies[6 * (row[0] as usize - 1)..];
    let b = &bodies[6 * (row[1] as usize - 1)..];
    let gap = speed(None, row, a, b) - row[21];
    if gap < -1e-9 || (loads[0] > 0. && gap > 1e-9) {
        return true;
    }
    if row[20] == 0. {
        return false;
    }
    let step = row[41];
    let x = loads[1] - step * speed(None, &row[22..], a, b);
    let y = loads[2] - step * speed(None, &row[44..], a, b);
    let length = super::hypot(x, y);
    let scale = if length > 0. {
        (row[20] * loads[0] / length).min(1.)
    } else {
        1.
    };
    super::hypot(loads[1] - scale * x, loads[2] - scale * y) > step * 1e-9
}

#[inline(always)]
fn contact(
    pattern: Option<Pattern>,
    row: &[f64],
    loads: &mut [f64],
    bodies: &mut [f64],
    friction: bool,
    omega: f64,
) -> f64 {
    let (left, right) = endpoints(row, bodies);
    let normal = if let Some([n, _, _]) = pattern {
        left[n.linear] * row[4 + n.linear] - right[n.linear] * row[4 + n.linear]
    } else {
        speed(None, row, left, right)
    };
    let trial = loads[0] + (row[21] - normal) * row[19];
    let load = if omega == 1. {
        trial
    } else {
        loads[0] + omega * (trial - loads[0])
    }
    .max(0.);
    let change = load - loads[0];
    if let Some([n, _, _]) = pattern {
        left[n.linear] += row[4 + n.linear] * (change * row[2]);
        right[n.linear] += row[4 + n.linear] * (-change * row[3]);
    } else if change != 0. {
        apply(None, left, row, 0, change);
        apply(None, right, row, 1, -change);
    }
    loads[0] = load;
    if !friction || row[20] == 0. {
        return change.abs();
    }
    let (u, v) = (&row[22..], &row[44..]);
    let (mut x, mut y) = (0., 0.);
    if load != 0. {
        x = loads[1] - u[19] * speed(pattern.map(|p| p[1]), u, left, right);
        y = loads[2] - u[19] * speed(pattern.map(|p| p[2]), v, left, right);
        let cap = load * row[20];
        if x.abs() + y.abs() >= cap * (1. - 4. * f64::EPSILON) {
            let length = super::hypot(x, y);
            let scale = if length > 0. {
                (cap / length).min(1.)
            } else {
                0.
            };
            x *= scale;
            y *= scale;
        }
    }
    let (dx, dy) = (x - loads[1], y - loads[2]);
    if dx != 0. || dy != 0. {
        // Both tangents use the same pre-friction velocity.
        apply(pattern.map(|p| p[1]), left, u, 0, dx);
        apply(pattern.map(|p| p[2]), left, v, 0, dy);
        if row[3] != 0. {
            apply(pattern.map(|p| p[1]), right, u, 1, -dx);
            apply(pattern.map(|p| p[2]), right, v, 1, -dy);
        }
    }
    loads[1] = x;
    loads[2] = y;
    change.abs().max(dx.abs()).max(dy.abs())
}

struct Batch<'a> {
    axes: &'a [f64],
    loads: &'a mut [f64],
    bodies: &'a mut [f64],
}

fn parse(packet: &mut [f64]) -> Option<([f64; 3], Batch<'_>)> {
    let (header, rest) = packet.split_first_chunk_mut::<5>()?;
    let [count, size, x, y, z] = *header;
    let n = crate::packet_index(count, crate::LIMIT)?;
    let m = crate::packet_index(size, 2 * n)?;
    if m == 0 || rest.len() != 70 * n + 6 * m || !rest.iter().all(|v| v.is_finite()) {
        return None;
    }
    let (axes, state) = rest.split_at_mut(66 * n);
    if !valid_endpoints(axes, m) {
        return None;
    }
    let (loads, bodies) = state.split_at_mut(4 * n);
    Some((
        [x, y, z],
        Batch {
            axes,
            loads,
            bodies,
        },
    ))
}

pub fn run(packet: &mut [f64]) -> i32 {
    let Some(([warm, limit, omega], b)) = parse(packet) else {
        return -1;
    };
    let (Some(warm), Some(limit)) = (
        crate::packet_index(warm, 480),
        crate::packet_index(limit, 512),
    ) else {
        return -1;
    };
    if !omega.is_finite() {
        return -1;
    }
    sweeps(b.axes, b.loads, b.bodies, warm, limit, omega)
}

fn sweeps(
    axes: &[f64],
    loads: &mut [f64],
    bodies: &mut [f64],
    warm: usize,
    limit: usize,
    omega: f64,
) -> i32 {
    let mut solve = |p| {
        let passes = iterations(p, axes, loads, bodies, warm, limit, omega);
        if loads.iter().chain(bodies.iter()).all(|x| x.is_finite()) {
            passes
        } else {
            -1
        }
    };

    if axes.len() >= 132 && warm + limit >= 8 {
        // The tangent basis is generated by crossing X or Y with the normal.
        if axes.chunks_exact(66).all(|r| matches(r, basis(0, 2, 1))) {
            return solve(Some(basis(0, 2, 1)));
        }
        if axes.chunks_exact(66).all(|r| matches(r, basis(1, 2, 0))) {
            return solve(Some(basis(1, 2, 0)));
        }
        if axes.chunks_exact(66).all(|r| matches(r, basis(2, 1, 0))) {
            return solve(Some(basis(2, 1, 0)));
        }
    }
    solve(None)
}
#[inline(always)]
fn iterations(
    pattern: Option<Pattern>,
    axes: &[f64],
    loads: &mut [f64],
    bodies: &mut [f64],
    warm: usize,
    limit: usize,
    omega: f64,
) -> i32 {
    for (count, friction) in [(warm, false), (limit, true)] {
        for pass in 1..=count {
            let mut max = 0f64;
            for (row, load) in axes.chunks_exact(66).zip(loads.chunks_exact_mut(4)) {
                let delta = contact(
                    pattern,
                    row,
                    load,
                    bodies,
                    friction,
                    if friction { omega } else { 1. },
                );
                load[3] = delta;
                max = max.max(delta);
            }
            if max < 1e-11 {
                if friction {
                    return pass as i32;
                }
                break;
            }
        }
    }
    0
}

pub(super) fn valid_endpoints(axes: &[f64], m: usize) -> bool {
    axes.chunks_exact(66).all(|row| {
        row[0] != row[1]
            && row[..2]
                .iter()
                .all(|x| *x >= 1. && *x <= m as f64 && x.fract() == 0.)
    })
}

pub(super) fn mixed_pass(axes: &[f64], loads: &mut [f64], bodies: &mut [f64]) -> f64 {
    let mut change = 0f64;
    for (row, load) in axes.chunks_exact(66).zip(loads.chunks_exact_mut(4)) {
        change = change.max(contact(None, row, load, bodies, true, 1.));
    }
    change
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn friction_residual_accepts_saturated_slip_and_separating_unloaded_rows() {
        let mut row = [0.; 66];
        row[..5].copy_from_slice(&[1., 2., 1., 1., 1.]);
        row[20] = 0.5;
        row[22 + 5] = 1.;
        row[44 + 6] = 1.;
        row[41] = 0.5;
        let mut bodies = [0.; 12];
        bodies[1] = 3.;
        bodies[2] = 4.;
        assert!(!unresolved(&row, &[2., -0.6, -0.8], &bodies));
        assert!(unresolved(&row, &[2., -0.3, -0.4], &bodies));
        bodies[0] = 1.;
        assert!(unresolved(&row, &[2., -0.6, -0.8], &bodies));
        assert!(!unresolved(&row, &[0.; 3], &bodies));
        bodies[0] = -1.;
        assert!(unresolved(&row, &[0.; 3], &bodies));
    }

    #[test]
    fn moving_support_and_release() {
        let mut p = [0.; 87];
        p[..5].copy_from_slice(&[1., 2., 3., 10., 1.]);
        p[5..10].copy_from_slice(&[1., 2., 1., 0., 1.]);
        p[24] = 1.;
        p[81] = 2.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[75], 2.);
        assert_eq!(p[71], 2.);
        p[81] = 0.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[71], 0.);
        assert_eq!(p[75], 0.);
        p[5] = 0.;
        assert_eq!(run(&mut p), -1);
    }
}
