//! Discrete fixed-first collision pass. Corrections affect subsequent tests
//! immediately. Each output page replays the same order for host constraints.
use crate::{
    boxes,
    crossing::poly::pair,
    dot,
    geometry::{add, norm2, rotate, scale, sub, vec3, V},
    sphere, LIMIT, PAD, SCRATCH,
};
const HEADER: usize = 10;
const STRIDE: usize = 21;
const RECORD: usize = 56;
const MESH: f64 = 3.;

// Collider rows start with position, rotation and half-size, followed by
// kind, owner, layers, inverse mass, travel, speed threshold, restitution,
// sphere radius and broadphase bound. Negative bounds disable a row.
fn axis(b: &[f64]) -> V {
    rotate([b[3], b[4], b[5], b[6]], [0., 0., 1.])
}

// Output is normal, depth and up to sixteen points. Return -1 for a miss.
fn primitive(a: &[f64], b: &[f64], first: bool, gap: f64, out: &mut [f64]) -> Result<i32, ()> {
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

fn translate(row: &mut [f64], n: V, amount: f64) {
    let moved = add(vec3(row), n, amount * row[13]);
    row[..3].copy_from_slice(&moved);
}

// Header: fixed, total, exclusion count, support gap, seconds, cursor,
// candidate count (-1 direct), checks, narrow tests, resolved count.
// Rows | sorted exclusions | optional sweep keys | resolved keys | events.
fn pass(p: &mut [f64]) -> Result<usize, ()> {
    if p.len() < HEADER {
        return Err(());
    }
    let (h, tail) = p.split_at_mut(HEADER);
    if [0, 1, 2, 9]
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
    let cap = if n >= 64 && n - fixed >= 16 {
        32 * (n - fixed)
    } else {
        0
    };
    if STRIDE * n + links + cap + seen + RECORD > tail.len() {
        return Err(());
    }
    let (rows, tail) = tail.split_at_mut(STRIDE * n);
    let (excluded, tail) = tail.split_at_mut(links);
    let (keys, tail) = tail.split_at_mut(cap);
    let (resolved, events) = tail.split_at_mut(seen);
    if h[5] == -1. {
        if !excluded.is_sorted()
            || rows.chunks_exact(STRIDE).any(|r| {
                !r.iter().all(|x| x.is_finite())
                    || !matches!(r[10], 0. | 1. | 2. | 3.)
                    || r[13] < 0.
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
        let (left, right) = rows.split_at_mut(i.max(j) * STRIDE);
        let low = &mut left[i.min(j) * STRIDE..][..STRIDE];
        let high = &mut right[..STRIDE];
        let (a, b) = if i < j { (low, high) } else { (high, low) };
        if a[20] < 0. || b[20] < 0. || a[11] == b[11] {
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
        if norm2(sub(vec3(a), vec3(b))) > (a[20] + b[20] + PAD).powi(2) {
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
        let points = primitive(a, b, first, h[3], &mut out[4..])?;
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
        // Compound translations and speed curves need host state. End this
        // page before checking another pair, then resume with updated poses.
        if a[18] < 0. || b[18] < 0. {
            out[3] = -1.;
            break;
        }
        let normal = vec3(&out[4..]);
        let depth = out[7].max(0.);
        let approach = dot(&b[14..17], &normal) - dot(&a[14..17], &normal);
        let bounce = if first && approach >= depth - 1e-9 && approach > a[17].max(b[17]) * h[4] {
            (a[18] + b[18]) / 2.
        } else {
            0.
        };
        let correction = depth * (1. + bounce) / (a[13] + b[13]);
        if !correction.is_finite() {
            return Err(());
        }
        out[3] = correction;
        translate(a, normal, correction);
        translate(b, normal, -correction);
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
            b[19..21].fill(1.);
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
            b[20] = 10000.;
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
}
