//! World-space spring assembly. The same poses feed the energy query and
//! both adapters. The host applies one equal/opposite kick per active link.
use super::{index, springs, Equation, LIMIT};
use crate::geometry::{add, cross, dot, length, rotate, scale, sub, vec3, Q, V};
use crate::motion::{torque, PROPS};

const BODY: usize = PROPS + 31;
const LINK: usize = 37;

struct Anchor<'a> {
    body: &'a [f64],
    orientation: Q,
    arm: V,
    point: V,
    local: V,
}
impl<'a> Anchor<'a> {
    fn new(body: &'a [f64], local: V) -> Self {
        let orientation = body[23..27].try_into().unwrap();
        let arm = rotate(orientation, local);
        let point = add(vec3(&body[27..]), arm, 1.);
        Self {
            body,
            orientation,
            arm,
            point,
            local,
        }
    }
    fn drive(&self, dt: f64) -> V {
        let b = self.body;
        if b[42] == 0. {
            return [0.; 3];
        }
        let offset = add(self.local, vec3(&b[43..]), 1.);
        let target = add(
            rotate(b[46..50].try_into().unwrap(), offset),
            vec3(&b[50..]),
            1.,
        );
        scale(sub(target, self.point), 1. / dt)
    }
    fn response(&self, axis: V) -> (V, V) {
        let moment = cross(self.arm, axis);
        let spin = if self.body[22] == 0. {
            [0.; 3]
        } else {
            torque(self.body, self.orientation, moment)
        };
        (moment, spin)
    }
}

fn predict(b: &[f64], g: V, dt: f64, out: &mut [f64]) {
    if b[22] == 0. {
        return;
    }
    let velocity = add(vec3(&b[30..]), g, dt * 0.5);
    out[..3].copy_from_slice(&add(velocity, vec3(&b[36..]), dt * b[22] * 0.5));
    let moment = vec3(&b[39..]);
    let spin = vec3(&b[33..]);
    let next = if moment == [0.; 3] {
        spin
    } else {
        add(
            spin,
            torque(b, b[23..27].try_into().unwrap(), moment),
            dt * 0.5,
        )
    };
    out[3..].copy_from_slice(&next);
}

fn solve(p: &mut [f64]) -> Option<()> {
    let (h, data) = p.split_at_mut_checked(11)?;
    let n = index(h[0], LIMIT)?;
    let m = index(h[1], LIMIT)?;
    let dt = h[2];
    let energy_only = index(h[10], 1)? == 1;
    if n < 2
        || m == 0
        || data.len() != n * BODY + m * LINK
        || dt <= 0.
        || h[6] <= 0.
        || !h.iter().chain(data.iter()).all(|x| x.is_finite())
    {
        return None;
    }
    let (bodies, links) = data.split_at_mut(n * BODY);
    let mut velocities = vec![0.; if energy_only { 0 } else { 6 * n }];
    for (slot, body) in bodies.chunks_exact(BODY).enumerate() {
        index(body[0], 3)?;
        index(body[42], 1)?;
        if body[22] < 0. {
            return None;
        }
        if !energy_only {
            predict(
                body,
                vec3(&h[3..]),
                dt,
                &mut velocities[6 * slot..6 * slot + 6],
            )
        }
    }
    let active_space = if energy_only { 0 } else { m };
    let mut axes = Vec::<[f64; 24]>::with_capacity(active_space);
    let mut results = vec![[0.; 23]; active_space];
    let mut energy = 0.;
    for (slot, link) in links.chunks_exact(LINK).enumerate() {
        let i = index(link[0], n - 1)?;
        let j = index(link[1], n - 1)?;
        let (rest, k, d) = (link[8], link[9], link[10]);
        let mode = index(link[11], 3)?;
        let point = mode & 1 != 0;
        let cable = index(link[12], 1)? == 1;
        if i == j || k <= 0. || d < 0. || rest < 0. || (point && (rest != 0. || cable)) {
            return None;
        }
        if index(link[13], 1)? == 0 {
            continue;
        }
        let a = Anchor::new(&bodies[i * BODY..][..BODY], vec3(&link[2..]));
        let b = Anchor::new(&bodies[j * BODY..][..BODY], vec3(&link[5..]));
        let delta = sub(b.point, a.point);
        let len = length(delta);
        let stretch = len - rest;
        if energy_only {
            if !cable || stretch > 0. {
                energy += 0.5 * k * stretch * stretch
            }
            continue;
        }
        let out = &mut results[slot];
        out[..3].copy_from_slice(&a.point);
        out[3..6].copy_from_slice(&b.point);
        if !point && (len < h[6] || (cable && stretch < 0.)) {
            out[11] = len;
            continue;
        }
        let driver = sub(a.drive(dt), b.drive(dt));
        let count = if point { 3 } else { 1 };
        out[10] = count as f64;
        for axis in 0..count {
            let mut u = [0.; 3];
            if point {
                u[axis] = 1.
            } else {
                u = scale(delta, 1. / len);
            }
            let (ma, sa) = a.response(u);
            let (mb, sb) = b.response(u);
            let mut r = [0.; 24];
            r[..4].copy_from_slice(&[(i + 1) as f64, (j + 1) as f64, a.body[22], b.body[22]]);
            for (dest, v) in r[4..19].chunks_mut(3).zip([u, ma, mb, sa, sb]) {
                dest.copy_from_slice(&v)
            }
            let sep = if point { dot(&delta, &u) } else { len };
            out[11 + 4 * axis] = sep;
            r[19] = dt * (d + if mode & 2 == 0 { dt * k } else { 0. });
            r[20] = dt * k * (sep - rest);
            r[21] = dot(&driver, &u);
            r[22] = (!cable) as u8 as f64;
            r[23] = 1. / (r[2] + r[3] + dot(&ma, &sa) + dot(&mb, &sb));
            if r[23] <= 0. || !r.iter().all(|v| v.is_finite()) {
                return None;
            }
            axes.push(r);
        }
    }
    if energy_only {
        if !energy.is_finite() {
            return None;
        }
        h[7] = energy;
        return Some(());
    }
    if axes.len() > LIMIT {
        return None;
    }
    let mut rows: Vec<_> = axes
        .iter()
        .enumerate()
        .map(|(i, r)| Equation::spring(r, i, r[22] != 0.))
        .collect();
    let mut loads = vec![0.; rows.len()];
    let mut stats = [0.; 3];
    crate::NORMAL.with_borrow_mut(|solver| {
        springs::solve(&mut rows, &mut loads, &mut velocities, solver, &mut stats)
    })?;
    let mut cursor = 0;
    for out in &mut results {
        let count = out[10] as usize;
        let mut impulse = [0.; 3];
        for axis in 0..count {
            let row = &rows[cursor];
            let r = row.axis;
            let kick = loads[cursor];
            let closing = row.speed(&velocities) + r[21];
            let trial = r[20] - r[19] * closing;
            let error = (kick - if row.cap < 0. { trial.max(0.) } else { trial }).abs();
            out[12 + axis * 4..15 + axis * 4].copy_from_slice(&[closing, kick, error]);
            impulse = add(impulse, vec3(&r[4..]), kick);
            cursor += 1;
        }
        out[6..9].copy_from_slice(&impulse);
        if impulse != [0.; 3] {
            out[9] = if count == 3 { length(impulse) } else { out[13] } / dt;
        }
    }
    if !velocities
        .iter()
        .chain(results.iter().flatten())
        .all(|v| v.is_finite())
    {
        return None;
    }
    h[7..10].copy_from_slice(&stats);
    for (b, v) in bodies
        .chunks_exact_mut(BODY)
        .zip(velocities.chunks_exact(6))
    {
        b[30..36].copy_from_slice(v)
    }
    for (link, out) in links.chunks_exact_mut(LINK).zip(results) {
        link[14..].copy_from_slice(&out)
    }
    Some(())
}
pub(crate) fn run(p: &mut [f64]) -> i32 {
    solve(p).map_or(-1, |_| 0)
}
