//! Resident two-link fiber state. Reset, integrate, correct, restore
//! velocity or accumulate energy without allocating or moving node arrays.
use crate::{
    dot,
    geometry::{add, cross, length, norm2, normalized, scale, sub, vec3, V},
};
mod attachment;
pub const STRIDE: usize = 26;
pub const ROOT: usize = 2;
pub const JOINT: usize = 14;
pub const TIP: usize = 20;
const NORMAL: usize = 5;
const MIDDLE_GOAL: usize = 8;
const TIP_GOAL: usize = 11;
const HEADER: usize = 40;

fn write(row: &mut [f64], i: usize, v: V) {
    row[i..i + 3].copy_from_slice(&v)
}
fn fraction(row: &[f64]) -> f64 {
    let d = row[0] + row[1];
    if d == 0. {
        0.5
    } else {
        row[0] / d
    }
}
fn transformed(m: &[f64], [x, y, z]: V, direction: bool) -> V {
    let v = std::array::from_fn(|a| m[a] * x + m[4 + a] * y + m[8 + a] * z);
    if direction {
        return normalized(v);
    }
    let inv = 1. / (m[3] * x + m[7] * y + m[11] * z + m[15]);
    std::array::from_fn(|a| (v[a] + m[12 + a]) * inv)
}
fn transform(m: &[f64], row: &mut [f64], rest: &[f64]) {
    for k in [0, 3, 6, 9] {
        write(row, ROOT + k, transformed(m, vec3(&rest[k..]), k == 3))
    }
}
fn initialize(rest: &mut [f64], row: &mut [f64], xyz: &[f64]) {
    let center =
        |k: usize| std::array::from_fn(|a| (xyz[k + a] + xyz[k + a + 3] + xyz[k + a + 6]) / 3.);
    let root = center(0);
    let middle = center(9);
    let tip = vec3(&xyz[18..]);
    let normal = normalized(cross(sub(vec3(xyz), root), sub(vec3(&xyz[3..]), root)));
    for (offset, v) in [(0, root), (3, normal), (6, middle), (9, tip)] {
        write(rest, offset, v)
    }
    row[0] = length(sub(root, middle));
    row[1] = length(sub(middle, tip));
}
// Keep each root triangle fixed. Translate the middle ring and tip back
// to asset space using the inverse carrier pose supplied by the host.
fn deform(m: &[f64], rest: &[f64], row: &[f64], xyz: &mut [f64]) {
    let shift = sub(transformed(m, vec3(&row[JOINT..]), false), vec3(&rest[6..]));
    for k in [9, 12, 15] {
        write(xyz, k, add(vec3(&xyz[k..]), shift, 1.))
    }
    write(xyz, 18, transformed(m, vec3(&row[TIP..]), false));
}
fn constrain(origin: V, p: V, normal: V, len: f64, rise: f64) -> V {
    let delta = sub(p, origin);
    let height = dot(&delta, &normal);
    let d = length(delta);
    if d != 0. && height >= rise * d {
        return add(origin, scale(delta, 1. / d), len);
    }
    let tangent = add(delta, normal, -height);
    if norm2(tangent) < 1e-20 {
        return add(origin, normal, len);
    }
    let min = rise * len;
    let edge = add(
        scale(normalized(tangent), (len * len - min * min).sqrt()),
        normal,
        min,
    );
    add(origin, edge, 1.)
}
// Solve the two length residuals together. The off-diagonal term
// of the equal-mass constraint matrix is minus the link direction cosine.
fn project(root: V, mid: &mut V, tip: &mut V, a: f64, b: f64) {
    let u = sub(*mid, root);
    let v = sub(*tip, *mid);
    let (x, y) = (length(u), length(v));
    if x == 0. || y == 0. {
        return;
    }
    let (u, v) = (scale(u, 1. / x), scale(v, 1. / y));
    let c = dot(&u, &v);
    let correction = (y - b + c * (x - a)) / (2. - c * c);
    *mid = add(add(*mid, u, -(x - a) - c * correction), v, correction);
    *tip = add(*tip, v, -correction);
}
fn integrate(h: &[f64], row: &mut [f64], rest: &[f64]) {
    let (drag, spring, bend) = (h[4], h[5], h[6]);
    let old = [vec3(&row[MIDDLE_GOAL..]), vec3(&row[TIP_GOAL..])];
    if h[7] != 0. {
        transform(&h[8..], row, rest)
    }
    let inv = 1. / (1. + spring);
    let mut predict = |i: usize, k: usize, prior: V| -> V {
        std::array::from_fn(|axis| {
            let x = row[i + axis];
            let prev = row[i + axis + 3];
            row[i + axis + 3] = x;
            let goal = row[k + axis];
            let shift = prior[axis] - goal;
            ((x - prev + shift) * drag - shift + x + h[24 + axis] + goal * spring) * inv
        })
    };
    let mut mid = predict(JOINT, MIDDLE_GOAL, old[0]);
    let mut tip = predict(TIP, TIP_GOAL, old[1]);
    let (root, n) = (vec3(&row[ROOT..]), vec3(&row[NORMAL..]));
    if bend != 0. {
        // Implicit rank-one bending update from the same displacement
        // residual at both nodes, then two Newton length updates.
        let r = fraction(row);
        let gain = bend / (1. + spring + bend * (1. + r * r));
        let residual = add(
            sub(vec3(&row[MIDDLE_GOAL..]), mid),
            sub(vec3(&row[TIP_GOAL..]), tip),
            -r,
        );
        mid = add(mid, residual, gain);
        tip = add(tip, residual, -r * gain);
        for _ in 0..2 {
            project(root, &mut mid, &mut tip, row[0], row[1])
        }
    } else {
        for _ in 0..4 {
            mid = constrain(root, mid, n, row[0], h[2]);
            let delta = sub(tip, mid);
            let d = length(delta);
            if d == 0. {
                break;
            }
            let shift = 0.5 * (d - row[1]) / d;
            mid = add(mid, delta, shift);
            tip = add(tip, delta, -shift);
        }
    }
    write(row, JOINT, mid);
    write(row, TIP, tip);
}
fn energy(h: &mut [f64], row: &[f64]) {
    let (mass, k, kb) = (h[27], h[28], h[29]);
    if kb != 0. {
        let error = add(
            sub(vec3(&row[JOINT..]), vec3(&row[MIDDLE_GOAL..])),
            sub(vec3(&row[TIP..]), vec3(&row[TIP_GOAL..])),
            -fraction(row),
        );
        h[38] += 0.5 * kb * norm2(error);
    }
    for (i, goal) in [(JOINT, MIDDLE_GOAL), (TIP, TIP_GOAL)] {
        let p = vec3(&row[i..]);
        h[37] += 0.5 * mass * norm2(sub(p, vec3(&row[i + 3..]))) / (h[3] * h[3]);
        h[38] += 0.5 * k * norm2(sub(p, vec3(&row[goal..])));
        h[39] -= mass * dot(&p, &h[24..]);
    }
}
// Header: mode, count, rise, dt, drag, spring, bend, moved, matrix(16),
// acceleration(3), carrier position/velocity/spin(9), velocity flag,
// peak squared displacement or energy accumulators(3). Followed by
// rest vectors, node state, optional displacement velocities and mesh scratch.
pub fn run(p: &mut [f64]) -> i32 {
    if p.len() < HEADER {
        return -1;
    }
    let (h, rows) = p.split_at_mut(HEADER);
    let count = h[1] as usize;
    let velocities = h[36] != 0.;
    if count > rows.len() / STRIDE {
        return -1;
    }
    let size = count * (12 + STRIDE + 6 * velocities as usize + 21);
    if rows.len() != size && rows.len() != size + attachment::SIZE {
        return -1;
    }
    let (rows, load) = rows.split_at_mut(size);
    if count as f64 != h[1]
        || !matches!(h[0], 0. | 1. | 2. | 3. | 4. | 5. | 6. | 7. | 8. | 9.)
        || !matches!(h[36], 0. | 1.)
        || !(0.0..=1.).contains(&h[2])
        || h[3] <= 0.
        || !h[..37].iter().all(|x| x.is_finite())
    {
        return -1;
    }
    let mode = h[0] as usize;
    let (rest, rows) = rows.split_at_mut(12 * count);
    let (data, tail) = rows.split_at_mut(STRIDE * count);
    let (velocity, mesh) = tail.split_at_mut(6 * count * velocities as usize);
    if mode >= 7 {
        return attachment::run(mode, h[3], load, data, velocity, mesh);
    }
    let mut peak: f64 = 0.;
    for (i, row) in data.chunks_exact_mut(STRIDE).enumerate() {
        let rest = &mut rest[12 * i..];
        if mode == 5 {
            initialize(rest, row, &mesh[21 * i..]);
            continue;
        }
        if mode == 6 {
            deform(&h[8..], rest, row, &mut mesh[21 * i..]);
            continue;
        }
        if mode == 4 {
            energy(h, row);
            continue;
        }
        if mode == 0 {
            transform(&h[8..], row, rest);
            for (k, goal) in [(JOINT, MIDDLE_GOAL), (TIP, TIP_GOAL)] {
                let p = vec3(&row[goal..]);
                let v = add(
                    cross(vec3(&h[33..]), sub(p, vec3(&h[27..]))),
                    vec3(&h[30..]),
                    1.,
                );
                write(row, k, p);
                write(row, k + 3, add(p, v, -h[3]));
            }
            continue;
        }
        if mode == 3 {
            if !velocities {
                return -1;
            }
            for (k, offset) in [(JOINT, 0), (TIP, 3)] {
                write(
                    row,
                    k + 3,
                    sub(vec3(&row[k..]), vec3(&velocity[6 * i + offset..])),
                );
            }
            continue;
        }
        if mode == 1 {
            integrate(h, row, rest)
        }
        let n = vec3(&row[NORMAL..]);
        let mid = constrain(vec3(&row[ROOT..]), vec3(&row[JOINT..]), n, row[0], h[2]);
        let tip = constrain(mid, vec3(&row[TIP..]), n, row[1], h[2]);
        write(row, JOINT, mid);
        write(row, TIP, tip);
        let d = norm2(sub(tip, vec3(&row[TIP_GOAL..])));
        if !d.is_finite() {
            return -1;
        }
        peak = peak.max(d);
        if mode == 1 && velocities {
            write(velocity, 6 * i, sub(mid, vec3(&row[JOINT + 3..])));
            write(velocity, 6 * i + 3, sub(tip, vec3(&row[TIP + 3..])));
        }
    }
    if mode != 4 {
        h[37] = peak
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn translation_initializes_both_nodes_and_energy() {
        let mut p = [0.; HEADER + 12 + STRIDE + 6 + 21];
        p[..7].copy_from_slice(&[0., 1., 0.12, 0.25, 1., 0., 0.]);
        p[36] = 1.;
        for k in [8, 13, 18, 23] {
            p[k] = 1.;
        }
        // Unit links along +Z. Start translating at 4 mm/s.
        p[30] = 4.;
        p[HEADER..HEADER + 12].copy_from_slice(&[0., 0., 0., 0., 0., 1., 0., 0., 1., 0., 0., 2.]);
        let row = HEADER + 12;
        p[row] = 1.;
        p[row + 1] = 1.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[row + JOINT + 3], -1.);
        assert_eq!(p[row + TIP + 3], -1.);
        p[0] = 4.;
        p[26] = -10.;
        p[27] = 2.;
        p[28] = 5.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(&p[37..40], &[32., 0., 60.]);
        p[0] = 1.;
        p[26] = 0.;
        p[7] = 1.;
        p[20] = 1.;
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[row + JOINT], 1.);
        assert_eq!(p[row + TIP], 1.);
        assert_eq!(p[37], 0.);
        assert_eq!(
            &p[row + STRIDE..row + STRIDE + 6],
            &[1., 0., 0., 1., 0., 0.]
        );
        p[0] = 3.;
        p[row + TIP] += 0.5;
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[row + TIP + 3], 0.5);
        assert_eq!(run(&mut p[..HEADER]), -1);
        p[0] = 7.;
        assert_eq!(run(&mut p), -1);
    }
    #[test]
    fn collapsed_and_inverted_links_respect_tilt() {
        let z = [0., 0., 1.];
        assert_eq!(constrain([0.; 3], [0.; 3], z, 2., 0.12), [0., 0., 2.]);
        let edge = constrain([0.; 3], [1., 0., -1.], z, 2., 0.12);
        assert_eq!(edge[2], 0.24);
        assert!((length(edge) - 2.).abs() < 1e-14);
    }
}
