//! A single packet carries all ray hits, endpoint motions and external loads.
//! Prepare three opposing impulse axes per contact, solve all cars together,
//! then reduce wheel forces into the original endpoint loads.
use super::{apply, endpoints, speed};
use crate::{
    dot,
    geometry::{add, cross, norm2, normalized, rotate, scale, sub, vec3, Q, V},
    hypot,
    motion::{torque, PROPS},
    LIMIT,
};

// 0..9 contains IDs, world normal, hit point and steering degrees. Reuse
// 0..66 for solver axes. 66..71 returns normal/drive/lateral N, roll rad
// and compression mm. A negative compression means a rejected steep face.
// 71..84 contains suspension, material and driver inputs.
const ROW: usize = 84;
// Inertia, inverse mass, center, quaternion, force and moment. Velocities
// are packed separately for the shared sequential impulse iteration.
const BODY: usize = PROPS + 14;
fn orientation(b: &[f64]) -> Q {
    b[26..30].try_into().unwrap()
}

fn prepare_axis(row: &mut [f64], a: &[f64], b: &[f64], ra: V, rb: V, n: V) {
    let ca = cross(ra, n);
    let cb = cross(rb, n);
    let sa = torque(a, orientation(a), ca);
    let sb = torque(b, orientation(b), cb);
    row[2] = a[22];
    row[3] = b[22];
    for (to, v) in row[4..19].chunks_exact_mut(3).zip([n, ca, cb, sa, sb]) {
        to.copy_from_slice(&v);
    }
    row[19] = 1. / (a[22] + b[22] + dot(&ca, &sa) + dot(&cb, &sb));
}

fn body_at(id: f64) -> usize {
    (id as usize - 1) * BODY
}

fn prepare(row: &mut [f64], props: &[f64], m: usize, dt: f64) -> Option<()> {
    let [rest,radius,distance,damping,stiffness,grip,friction,throttle,drive,powered,brake,brake_force,wheels]:[f64;13]=row[71..84].try_into().unwrap();
    if !row[..9]
        .iter()
        .chain(&row[69..70])
        .chain(&row[71..84])
        .all(|v| v.is_finite())
        || row[0] == row[1]
        || row[..2]
            .iter()
            .any(|&id| id < 1. || id > m as f64 || id.fract() != 0.)
        || rest <= 0.
        || radius <= 0.
        || distance < 0.
        || damping < 0.
        || stiffness <= 0.
        || grip < 0.
        || friction < 0.
        || throttle.abs() > 1.
        || drive < 0.
        || powered < 0.
        || powered > wheels
        || !(0. ..=1.).contains(&brake)
        || brake_force < 0.
        || wheels < 1.
    {
        return None;
    }
    let a = &props[body_at(row[0])..];
    let b = &props[body_at(row[1])..];
    if a[22] <= 0. {
        return None;
    }
    let normal = vec3(&row[2..]);
    let point = vec3(&row[5..]);
    let q = orientation(a);
    let cosine = dot(&normal, &rotate(q, [0., 0., 1.]));
    if cosine <= 1e-4 {
        row[70] = -1.;
        return Some(());
    }
    let (sin, cos) = libm::sincos(row[8] * std::f64::consts::PI / 180.);
    let heading = rotate(q, [sin, cos, 0.]);
    let forward = normalized(add(
        heading,
        normal,
        -dot(&normal, &heading) / norm2(normal),
    ));
    let right = cross(forward, normal);
    let ra = sub(point, vec3(&a[23..]));
    let rb = sub(point, vec3(&b[23..]));
    for (axis, n) in row[..66].chunks_exact_mut(22).zip([normal, forward, right]) {
        prepare_axis(axis, a, b, ra, rb, n);
        if !axis[19].is_finite() || axis[19] <= 0. {
            return None;
        }
    }
    let compression = (rest + radius - distance).clamp(0., rest);
    row[20] = dt * (damping + dt * stiffness) / cosine;
    row[21] = dt * stiffness * compression;
    row[42] = if powered > 0. {
        throttle * drive * 1000. * dt / powered
    } else {
        0.
    };
    row[43] = brake * brake_force * 1000. * dt / wheels;
    row[64] = grip * friction;
    row[66..69].fill(0.);
    row[70] = compression;
    row[73..76].copy_from_slice(&ra);
    row[76..79].copy_from_slice(&rb);
    Some(())
}

pub fn run(p: &mut [f64]) -> i32 {
    let Some(([count, size, dt, gx, gy, gz], data)) = p.split_first_chunk_mut::<6>() else {
        return -1;
    };
    let (n, m, dt) = (*count as usize, *size as usize, *dt);
    if n > LIMIT
        || m > 2 * n
        || *count != n as f64
        || *size != m as f64
        || data.len() < ROW * n + (BODY + 6) * m
        || dt <= 0.
        || !dt.is_finite()
    {
        return -1;
    }
    let (rows, tail) = data.split_at_mut(ROW * n);
    let (bodies, tail) = tail.split_at_mut(6 * m);
    let props = &mut tail[..BODY * m];
    if !bodies.iter().chain(props.iter()).all(|x| x.is_finite()) {
        return -1;
    }
    for (b, state) in props.chunks_exact(BODY).zip(bodies.chunks_exact_mut(6)) {
        let inv = b[22];
        if inv < 0. {
            return -1;
        }
        if inv == 0. {
            continue;
        }
        let v = add(
            add(vec3(state), [*gx, *gy, *gz], dt),
            vec3(&b[30..]),
            inv * dt,
        );
        let spin = add(
            vec3(&state[3..]),
            torque(b, orientation(b), vec3(&b[33..])),
            dt,
        );
        state[..3].copy_from_slice(&v);
        state[3..].copy_from_slice(&spin);
    }
    for row in rows.chunks_exact_mut(ROW) {
        if prepare(row, props, m, dt).is_none() {
            return -1;
        }
    }
    for _ in 0..16 {
        for row in rows.chunks_exact_mut(ROW) {
            if row[70] < 0. {
                continue;
            }
            let (axes, loads) = row.split_at_mut(66);
            let (a, b) = endpoints(axes, bodies);
            let (u, v) = (&axes[22..], &axes[44..]);
            // Include the velocity change due to this spring in the damper term.
            let gain = axes[20];
            let old = loads[0];
            let next = (old
                + (axes[21] - gain * speed(None, axes, a, b) - old) / (1. + gain / axes[19]))
                .max(0.);
            let change = next - old;
            if change != 0. {
                apply(None, a, axes, 0, change);
                apply(None, b, axes, 1, -change);
            }
            loads[0] = next;
            // Braking takes priority over drive. Both tangents use the same
            // pre-friction velocities and share a single Coulomb disk.
            let brake = u[21];
            let x = if brake > 0. {
                (loads[1] - speed(None, u, a, b) * u[19]).clamp(-brake, brake)
            } else {
                u[20]
            };
            let y = loads[2] - speed(None, v, a, b) * v[19];
            let limit = v[20] * next;
            let length = hypot(x, y);
            let scale = if length > limit { limit / length } else { 1. };
            let (x, y) = (x * scale, y * scale);
            let (dx, dy) = (x - loads[1], y - loads[2]);
            if dx != 0. || dy != 0. {
                apply(None, a, u, 0, dx);
                apply(None, a, v, 0, dy);
                if axes[3] != 0. {
                    apply(None, b, u, 1, -dx);
                    apply(None, b, v, 1, -dy);
                }
            }
            loads[1] = x;
            loads[2] = y;
        }
    }
    // Later wheels can change an earlier wheel's final surface speed.
    for row in rows.chunks_exact_mut(ROW) {
        if row[70] < 0. {
            continue;
        }
        let (a, b) = endpoints(row, bodies);
        row[69] -= speed(None, &row[22..], a, b) * dt / row[72];
        let force: V = std::array::from_fn(|k| {
            (row[4 + k] * row[66] + row[26 + k] * row[67] + row[48 + k] * row[68]) * (1. / dt)
        });
        for side in 0..2 {
            let at = body_at(row[side]);
            if props[at + 22] == 0. {
                continue;
            }
            let f = if side == 0 { force } else { scale(force, -1.) };
            let moment = cross(vec3(&row[73 + 3 * side..]), f);
            for k in 0..3 {
                props[at + 30 + k] += f[k];
                props[at + 33 + k] += moment[k];
            }
        }
        for load in &mut row[66..69] {
            *load /= 1000. * dt;
        }

        if !row[66..71].iter().all(|x| x.is_finite()) {
            return -1;
        }
    }
    if !props.iter().all(|x| x.is_finite()) {
        return -1;
    }
    n as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn moving_ground_reaction_and_invalid_hits() {
        let mut p = vec![0.; 6 + ROW + 12 + BODY * 2];
        p[..6].copy_from_slice(&[1., 2., 0.01, 0., 0., -100.]);
        p[6..15].copy_from_slice(&[1., 2., 0., 0., 1., 0., 0., -1., 0.]);
        p[77..90].copy_from_slice(&[1., 1., 1., 0., 100., 1., 1., 1., 0.01, 1., 0., 0., 1.]);
        let a = 6 + ROW + 12;
        for b in p[a..].chunks_exact_mut(BODY) {
            b[22] = 1.;
            b[29] = 1.;
        }
        let mut bad = p.clone();
        bad[6] = 3.;
        assert_eq!(run(&mut bad), -1);
        let mut wall = p.clone();
        wall[8] = 1.;
        wall[10] = 0.;
        assert_eq!(run(&mut wall), 1);
        assert_eq!(wall[76], -1.);
        assert_eq!(wall[6 + ROW + 2], -1.);
        assert_eq!(run(&mut p), 1);
        assert!(p[a + 32] > 0. && p[a + 31] > 0.);
        for i in 30..36 {
            assert_eq!(p[a + i], -p[a + BODY + i]);
        }
    }
}
