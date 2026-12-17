//! Discrete fixed-first collision pass. Corrections affect subsequent tests
//! immediately. Each output page replays the same order for host constraints.
use crate::{
    boxes,
    crossing::poly::pair,
    dot,
    geometry::{add, norm2, rotate, scale, sub, vec3, V},
    sphere, LIMIT, PAD, SCRATCH,
};
pub(crate) const GAP: f64 = 1e-7;
pub(super) const HEADER: usize = 12;
pub(super) const STRIDE: usize = 23;
// Eight manifold fields, sixteen XYZ points, then friction, threshold and
// eligibility for the velocity response batch. Keep the sweep bound last in STRIDE.
pub(super) const MATERIAL: usize = 8 + 3 * 16;
pub(super) const RECORD: usize = MATERIAL + 3;
pub(crate) const MESH: f64 = 3.;

// Collider rows start with position, rotation and half-size, followed by
// kind, owner, layers, inverse mass, travel, speed threshold, restitution,
// sphere radius, next sibling index, friction and broadphase bound. Negative bounds disable a row.
fn axis(b: &[f64]) -> V {
    rotate([b[3], b[4], b[5], b[6]], [0., 0., 1.])
}

// Output is normal, depth and up to sixteen points. Return -1 for a miss.
pub(crate) fn primitive(
    a: &[f64],
    b: &[f64],
    first: bool,
    gap: f64,
    out: &mut [f64],
) -> Result<i32, ()> {
    if a[10] == 1. || b[10] == 1. {
        let swap = a[10] != 1.;
        let (s, t) = if swap { (b, a) } else { (a, b) };
        let mut p = [0.; 27];
        p[0] = t[10];
        p[1..11].copy_from_slice(&t[..10]);
        if t[10] == 1. {
            p[8] = t[19]
        }
        p[11] = -1.;
        p[12] = 1e-8;
        p[13..16].copy_from_slice(&s[..3]);
        p[16] = s[19];
        match sphere::run(&mut p) {
            0 => return Ok(-1),
            1 => {}
            _ => return Err(()),
        }
        let n = vec3(&p[21..]);
        out[..3].copy_from_slice(&if swap { scale(n, -1.) } else { n });
        out[3] = p[24];
        out[4..7].copy_from_slice(&add(vec3(s), n, -s[19]));
        return Ok(1);
    }
    if a[10] == 2. && b[10] == 2. {
        let mut p = [0.; 30];
        p[1..4].copy_from_slice(&sub(vec3(a), vec3(b)));
        for (at, row) in [(4, a), (9, b)] {
            p[at..at + 3].copy_from_slice(&axis(row));
            p[at + 3] = row[7].max(row[8]);
            p[at + 4] = row[9];
        }
        let count = pair::run(&mut p);
        if count < 0 {
            return Err(());
        }
        if count == 0 {
            return Ok(-1);
        }
        out[..4].copy_from_slice(&p[14..18]);
        for (dst, src) in out[4..]
            .chunks_exact_mut(3)
            .zip(p[18..].chunks_exact(3))
            .take(count as usize)
        {
            dst.copy_from_slice(&add(vec3(src), vec3(b), 1.))
        }
        return Ok(count);
    }
    let swap = a[10] == 2.;
    let (x, y) = if swap { (b, a) } else { (a, b) };
    let mut p = [0.; 82];
    p[0] = if y[10] == 2. {
        5.
    } else if first {
        1.
    } else {
        0.
    };
    p[1] = gap;
    p[2..12].copy_from_slice(&x[..10]);
    p[12..22].copy_from_slice(&y[..10]);
    let count = boxes::run(&mut p);
    if !(0..=17).contains(&count) {
        return Err(());
    }
    if count == 0 {
        return Ok(-1);
    }
    let len = 4 + 3 * (count as usize - 1);
    out[..len].copy_from_slice(&p[22..22 + len]);
    if swap {
        for x in &mut out[..3] {
            *x = -*x
        }
    }
    Ok(count - 1)
}

// Negative material codes address [count, speed, coefficient, ...].
fn coefficient(code: f64, data: &[f64], speed: f64) -> Result<f64, ()> {
    if (0. ..=1.).contains(&code) {
        return Ok(code);
    }
    if code >= 0. || code.fract() != 0. {
        return Err(());
    }
    let (&count, rest) = data
        .get((-code - 1.) as usize..)
        .and_then(|d| d.split_first())
        .ok_or(())?;
    if !(2. ..=32.).contains(&count) || count.fract() != 0. {
        return Err(());
    }
    let points = rest.get(..2 * count as usize).ok_or(())?;
    let mut last = -1.;
    let mut value = 0.;
    let mut result = None;
    for pair in points.chunks_exact(2) {
        let (x, y) = (pair[0], pair[1]);
        if !(0. ..=1e9).contains(&x) || x <= last || !(0. ..=1.).contains(&y) {
            return Err(());
        }
        if result.is_none() && speed <= x {
            result = Some(if last < 0. || speed == x {
                y
            } else {
                value + (y - value) * ((speed - last) / (x - last))
            });
        }
        last = x;
        value = y;
    }
    Ok(result.unwrap_or(value))
}

fn pair_bounce(a: f64, b: f64, data: &[f64], speed: f64) -> Result<f64, ()> {
    Ok((coefficient(a, data, speed)? + coefficient(b, data, speed)?) / 2.)
}

pub(super) fn velocity_target(
    a: f64,
    b: f64,
    materials: &[f64],
    approach: f64,
    threshold: f64,
) -> Result<f64, ()> {
    if !approach.is_finite() || !threshold.is_finite() || threshold < 0. {
        return Err(());
    }
    let speed = -approach;
    let bounce = pair_bounce(a, b, materials, speed.max(0.))?;
    Ok(if speed > threshold {
        bounce * speed
    } else {
        0.
    })
}

// Velocity rows use the actual pre-impulse point speed, including spin.
// [material words, active rows, materials..., (a, b, signed speed, threshold, target)...]
// Retain spare row capacity between passes. A failed packet has no usable output.
pub fn targets(packet: &mut [f64]) -> i32 {
    let Some((header, body)) = packet.split_first_chunk_mut::<2>() else {
        return -1;
    };
    let [words, count] = *header;
    if !(0. ..=body.len() as f64).contains(&words) || words.fract() != 0. {
        return -1;
    }
    let (materials, rows) = body.split_at_mut(words as usize);
    if rows.len() % 5 != 0
        || !(0. ..=(rows.len() / 5) as f64).contains(&count)
        || count.fract() != 0.
    {
        return -1;
    }
    for row in rows.chunks_exact_mut(5).take(count as usize) {
        let Ok(target) = velocity_target(row[0], row[1], materials, row[2], row[3]) else {
            return -1;
        };
        row[4] = target;
    }
    count as i32
}

// Siblings form a ring, so even a hit on the last part moves the whole body.
fn translate(rows: &mut [f64], start: usize, n: V, amount: f64) -> Result<(), ()> {
    let owner = rows[start * STRIDE + 11];
    let distance = amount * rows[start * STRIDE + 13];
    if distance == 0. {
        return Ok(());
    }
    let mut index = start;
    let total = rows.len() / STRIDE;
    for _ in 0..total {
        let row = &mut rows[index * STRIDE..][..STRIDE];
        if row[11] != owner || !(0. ..total as f64).contains(&row[20]) || row[20].fract() != 0. {
            return Err(());
        }
        let moved = add(vec3(row), n, distance);
        row[..3].copy_from_slice(&moved);
        index = row[20] as usize;
        if index == start {
            return Ok(());
        }
    }
    Err(())
}

pub(crate) fn mix_friction(a: f64, b: f64) -> f64 {
    // Scale before adding only on overflow, preserving the existing rounding
    // for subnormal inputs. Friction is nonnegative and can exceed one.
    let sum = a + b;
    if sum.is_finite() {
        sum * 0.5
    } else {
        a * 0.5 + b * 0.5
    }
}

pub(crate) fn project(
    rows: &mut [f64],
    materials: &[f64],
    h: &[f64],
    out: &mut [f64],
    first: bool,
) -> Result<(), ()> {
    let (i, j) = (out[0] as usize, out[1] as usize);
    if i >= rows.len() / STRIDE
        || j >= rows.len() / STRIDE
        || i == j
        || !out[4..8].iter().all(|x| x.is_finite())
    {
        return Err(());
    }
    let a = &rows[i * STRIDE..][..STRIDE];
    let b = &rows[j * STRIDE..][..STRIDE];
    let normal = vec3(&out[4..]);
    let depth = out[7].max(0.);
    let approach = dot(&b[14..17], &normal) - dot(&a[14..17], &normal);
    // The host encodes all-zero curves as zero, all other curves as negative offsets.
    let elastic = a[18] != 0. || b[18] != 0.;
    // A separated pair arriving at the contact boundary has a real impact
    // even below the resting speed cutoff. A support accelerating into the
    // surface starts with no gap and still needs the anti-jitter threshold.
    let threshold = if elastic && first && depth <= GAP && approach - depth > GAP {
        0.
    } else {
        a[17].max(b[17])
    };
    out[MATERIAL] = mix_friction(a[21], b[21]);
    out[MATERIAL + 1] = threshold;
    out[MATERIAL + 2] = if elastic { 1. } else { 0. };
    let bounce = if first && approach >= depth - 1e-9 && approach > threshold * h[4] {
        let speed = approach / h[4];
        pair_bounce(a[18], b[18], materials, speed)?
    } else {
        0.
    };
    let correction = depth * (1. + bounce) / (a[13] + b[13]);
    if !correction.is_finite() {
        return Err(());
    }
    out[3] = correction;
    translate(rows, i, normal, correction)?;
    translate(rows, j, normal, -correction)?;
    Ok(())
}

pub(super) fn sweep_capacity(n: usize, fixed: usize) -> usize {
    if n >= 64 && n - fixed >= 16 {
        32 * (n - fixed)
    } else {
        0
    }
}

// Header: fixed, total, exclusion count, support gap, seconds, cursor,
// candidate count (-1 direct), checks, narrow tests, resolved count, material data length,
// one-based event slot for a mesh response (zero for traversal).
// Rows | sorted exclusions | materials | optional sweep keys | resolved keys | events.
fn pass(p: &mut [f64]) -> Result<usize, ()> {
    if p.len() < HEADER {
        return Err(());
    }
    let (h, tail) = p.split_at_mut(HEADER);
    if [0, 1, 2, 9, 10]
        .iter()
        .any(|&i| h[i] < 0. || h[i] > tail.len() as f64 || h[i].fract() != 0.)
    {
        return Err(());
    }
    let (fixed, n, links, seen) = (h[0] as usize, h[1] as usize, h[2] as usize, h[9] as usize);
    if n > LIMIT || fixed >= n || !h[3].is_finite() || h[3] < 0. || !h[4].is_finite() || h[4] <= 0.
    {
        return Err(());
    }
    let cap = sweep_capacity(n, fixed);
    if STRIDE * n + links + h[10] as usize + cap + seen + RECORD > tail.len() {
        return Err(());
    }
    let (rows, tail) = tail.split_at_mut(STRIDE * n);
    let (excluded, tail) = tail.split_at_mut(links);
    let (materials, tail) = tail.split_at_mut(h[10] as usize);
    let (keys, tail) = tail.split_at_mut(cap);
    let (resolved, events) = tail.split_at_mut(seen);
    // A mesh query ends a page. Apply its manifold without advancing the
    // cursor, even if that query was the very last candidate.
    if h[11] != 0. {
        if h[11].fract() != 0. || h[11] < 1. || h[11] > (events.len() / RECORD) as f64 {
            return Err(());
        }
        let out = &mut events[(h[11] as usize - 1) * RECORD..][..RECORD];
        if out[2] != -1. || out[3] != -1. {
            return Err(());
        }
        let key = out[0] * n as f64 + out[1];
        let first = resolved.binary_search_by(|k| k.total_cmp(&key)).is_err();
        project(rows, materials, h, out, first)?;
        h[11] = 0.;
        return Ok(1);
    }
    if h[5] == -1. {
        if !excluded.is_sorted()
            || rows.chunks_exact(STRIDE).any(|r| {
                !r.iter().all(|x| x.is_finite())
                    || !matches!(r[10], 0. | 1. | 2. | 3.)
                    || r[13] < 0.
                    || r[17] < 0.
                    || r[21] < 0.
                    || coefficient(r[18], materials, 0.).is_err()
            })
        {
            return Err(());
        }
        if !resolved.is_sorted() {
            resolved.sort_unstable_by(f64::total_cmp)
        }
        h[6] = -1.;
        if cap > 0 {
            SCRATCH.with_borrow_mut(|s| {
                if s.collect(rows, STRIDE, fixed) >= 0 {
                    h[6] = s.pairs.len() as f64;
                    for (key, &(i, j)) in keys.iter_mut().zip(&s.pairs) {
                        *key = ((fixed + i as usize) * n + j as usize) as f64
                    }
                }
            });
        }
        h[5] = if h[6] < 0. { (fixed * n) as f64 } else { 0. };
    }
    if h[5] < 0. || h[5].fract() != 0. || h[6] < -1. || h[6] > cap as f64 || h[6].fract() != 0. {
        return Err(());
    }
    let direct = h[6] < 0.;
    let end = if direct {
        (n as u64).pow(2)
    } else {
        h[6] as u64
    };
    let mut cursor = h[5] as u64;
    let mut count = 0;
    h[7] = 0.;
    h[8] = 0.;
    while cursor < end {
        let key = if direct {
            cursor as usize
        } else {
            keys[cursor as usize] as usize
        };
        cursor += 1;
        let (i, j) = (key / n, key % n);
        if i >= n || i < fixed {
            return Err(());
        }
        if j >= fixed && j <= i {
            if !direct {
                return Err(());
            }
            cursor = (i * n + i) as u64 + 1;
            continue;
        }
        let a = &rows[i * STRIDE..][..STRIDE];
        let b = &rows[j * STRIDE..][..STRIDE];
        if a[22] < 0. || b[22] < 0. || a[11] == b[11] {
            continue;
        }
        let (x, y) = (a[12] as u32, b[12] as u32);
        if (x >> 16) & y == 0 || (y >> 16) & x == 0 {
            continue;
        }
        let link = a[11] * n as f64 + b[11];
        if excluded.binary_search_by(|k| k.total_cmp(&link)).is_ok() {
            continue;
        }
        h[7] += 1.;
        if norm2(sub(vec3(a), vec3(b))) > (a[22] + b[22] + PAD).powi(2) {
            continue;
        }
        h[8] += 1.;
        let first = resolved
            .binary_search_by(|k| k.total_cmp(&(key as f64)))
            .is_err();
        let out = &mut events[count * RECORD..][..RECORD];
        out[0] = i as f64;
        out[1] = j as f64;
        if a[10] == MESH || b[10] == MESH {
            out[2] = -1.;
            out[3] = -1.;
            count += 1;
            break;
        }
        let points = primitive(a, b, first, h[3], &mut out[4..MATERIAL])?;
        if points < 0 {
            continue;
        }
        // An already constrained pair with no translation has no more
        // work for the host. Its broad and narrow checks still count.
        if !first && out[7] <= 0. {
            continue;
        }
        count += 1;
        out[2] = if first { points as f64 } else { 0. };
        project(rows, materials, h, out, first)?;
        if count == events.len() / RECORD {
            break;
        }
    }
    h[5] = if cursor >= end { -2. } else { cursor as f64 };
    Ok(count)
}
pub fn run(p: &mut [f64]) -> i32 {
    pass(p).map_or(-1, |n| n as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spheres(fixed: usize, n: usize, slots: usize) -> Vec<f64> {
        let cap = if n >= 64 && n - fixed >= 16 {
            32 * (n - fixed)
        } else {
            0
        };
        let mut p = vec![0.; HEADER + STRIDE * n + cap + slots * RECORD];
        p[..6].copy_from_slice(&[fixed as f64, n as f64, 0., 0., 0.01, -1.]);
        for (i, b) in p[HEADER..].chunks_exact_mut(STRIDE).take(n).enumerate() {
            b[6] = 1.;
            b[7..11].fill(1.);
            b[11] = i as f64;
            b[12] = 65537.;
            b[13] = if i < fixed { 0. } else { 1. };
            b[19] = 1.;
            b[20] = i as f64;
            b[22] = 1.;
        }
        p
    }

    #[test]
    fn correction_creates_the_next_hit_across_pages() {
        let mut p = spheres(2, 3, 1);
        p[HEADER + STRIDE] = 3.75;
        p[HEADER + 2 * STRIDE] = 1.5;
        let out = HEADER + 3 * STRIDE;
        assert_eq!(run(&mut p), 1);
        assert_eq!(&p[out..out + 4], &[2., 0., 1., 0.5]);
        assert_eq!(p[HEADER + 2 * STRIDE], 2.);
        assert_eq!(run(&mut p), 1);
        assert_eq!(&p[out..out + 4], &[2., 1., 1., 0.25]);
        assert_eq!(p[HEADER + 2 * STRIDE], 1.75);
        assert_eq!(run(&mut p), 0);
        assert_eq!(p[5], -2.);
    }

    #[test]
    fn mixes_materials_without_clamping_and_rejects_negative_friction() {
        for (a, b, expected) in [(0.25, 2.25, 1.25), (f64::MAX, f64::MAX, f64::MAX)] {
            let mut p = spheres(1, 2, 1);
            let moving = HEADER + STRIDE;
            p[moving] = 1.5;
            p[HEADER + 21] = a;
            p[moving + 21] = b;
            p[HEADER + 17] = 0.125;
            p[moving + 17] = 0.5;
            assert_eq!(run(&mut p), 1);
            assert_eq!(&p[moving + STRIDE + MATERIAL..], &[expected, 0.5, 0.]);
        }
        let mut p = spheres(1, 2, 1);
        p[HEADER + 21] = -0.1;
        assert_eq!(run(&mut p), -1);
    }

    #[test]
    fn only_fresh_boundary_impacts_bypass_resting_cutoff() {
        for (depth, travel, expected) in [
            (0., 0.001, 0.),
            (0., 1e-9, 2.),
            (0.001, 0.001, 2.),
            (0.001, 0.002, 2.),
        ] {
            let mut p = spheres(1, 2, 1);
            let at = HEADER + STRIDE;
            p[at] = 2. - depth;
            p[at + 14] = -travel;
            p[at + 17] = 2.;
            p[at + 18] = 0.8;
            assert_eq!(run(&mut p), 1);
            assert_eq!(p[at + STRIDE + MATERIAL + 1], expected);
        }
    }

    #[test]
    fn restitution_applies_only_once() {
        let mut p = spheres(1, 2, 1);
        p[HEADER + 18] = 1.;
        let at = HEADER + STRIDE;
        p[at + 18] = 1.;
        p[at + 14] = -1.;
        p[at] = 1.5;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[at], 2.5);
        p[at] = 1.5;
        p[5] = -1.;
        p[9] = 1.;
        p.insert(at + STRIDE, 2.);
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[at], 2.);
    }

    #[test]
    fn dense_overflow_visits_all_pairs_in_order() {
        // Every pair passes broadphase but exact distances reject all
        // except a fixed-first chain. Check direct scan beyond the page cap.
        let mut p = spheres(48, 64, 3);
        for i in 0..64 {
            let b = &mut p[HEADER + i * STRIDE..];
            b[22] = 10000.;
            b[0] = (i % 48) as f64 * 5.;
        }
        let mut hits = vec![];
        let mut checks = 0.;
        loop {
            let count = run(&mut p);
            assert!(count >= 0);
            assert_eq!(p[6], -1.);
            checks += p[7];
            for row in p[p.len() - 3 * RECORD..]
                .chunks_exact(RECORD)
                .take(count as usize)
            {
                hits.push((row[0] as usize, row[1] as usize))
            }
            if p[5] < 0. {
                break;
            }
        }
        assert_eq!(checks, 888.);
        assert_eq!(hits, (0..16).map(|i| (i + 48, i)).collect::<Vec<_>>());
    }

    #[test]
    fn curve_bounds_knots_and_invalid_data() {
        let data = [3., 10., 0.1, 20., 0.8, 40., 0.4];
        for (speed, expected) in [(0., 0.1), (20., 0.8), (30., 0.6), (50., 0.4)] {
            assert!((coefficient(-1., &data, speed).unwrap() - expected).abs() < 1e-12);
        }
        for code in [-0.5, -2., -1e99, 1.1] {
            assert!(coefficient(code, &data, 0.).is_err());
        }
        assert!(coefficient(-1., &[2., 1., 0., 1., 1.], 0.).is_err());
        assert!(coefficient(-1., &data[..6], 0.).is_err());
    }

    #[test]
    fn velocity_page_uses_each_point_speed_and_rejects_damaged_materials() {
        let mut p = [
            5., 2., 2., 0., 1., 100., 0., -1., 0.5, -25., 0., 0., -1., 0.5, -75., 0., 0.,
        ];
        assert_eq!(targets(&mut p), 2);
        assert_eq!(p[11], 25. * 0.625);
        assert_eq!(p[16], 75. * 0.375);
        for len in 0..p.len() {
            assert_eq!(targets(&mut p[..len]), -1);
        }
        p[5] = 0.;
        assert_eq!(targets(&mut p), -1);
    }

    #[test]
    fn reject_invalid_sibling_links() {
        for next in [0., 1.5, 2., 3.] {
            let mut p = spheres(1, 3, 1);
            let at = HEADER + STRIDE;
            p[at] = 1.5;
            p[at + 20] = next;
            p[at + STRIDE + 11] = 1.;
            assert_eq!(run(&mut p), -1);
        }
    }
}
