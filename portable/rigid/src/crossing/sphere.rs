use super::{cuts, Path};
use crate::{
    dot,
    geometry::{length, norm2, V},
};

// Keep the inside endpoint, so the manifold probe can see the result.
fn root(mut lo: f64, mut hi: f64, f: impl Fn(f64) -> f64) -> f64 {
    for _ in 0..52 {
        let mid = (lo + hi) / 2.;
        if f(mid) < 0. {
            lo = mid
        } else {
            hi = mid
        }
    }
    hi
}
pub(super) fn entry(Path { p, v, a }: Path, r: f64, start: f64, end: f64) -> Option<f64> {
    let gap = |t: f64| r * r - norm2(std::array::from_fn(|i| p[i] + t * (v[i] + t * a[i])));
    if gap(start) >= 0. {
        return Some(start);
    }
    let c0 = dot(&p, &v);
    let c1 = norm2(v) + 2. * dot(&p, &a);
    let c2 = 3. * dot(&v, &a);
    let c3 = 2. * norm2(a);
    if c3 == 0. {
        if c0 + c1 * start >= 0. {
            return None;
        }
        let closest = -c0 / c1;
        let clearance = gap(closest);
        if clearance >= 0. {
            let t = closest - (clearance / c1).sqrt();
            if t <= end {
                return Some(start.max(t));
            }
        }
        return (gap(end) >= 0.).then_some(end);
    }
    // The derivative of squared distance is cubic. Split it at its extrema
    // to isolate every local minimum, even between two separated endpoints.
    let slope = |t: f64| c0 + t * (c1 + t * (c2 + t * c3));
    let mut times = [end; 3];
    let mut n = 1;
    let disc = c2 * c2 - 3. * c3 * c1;
    if disc > 0. {
        let q = -c2 - if c2 < 0. { -disc.sqrt() } else { disc.sqrt() };
        for t in [q / (3. * c3), c1 / q] {
            if t > start && t < end {
                times[n] = t;
                n += 1
            }
        }
        times[..n].sort_unstable_by(f64::total_cmp);
    }
    let mut lo = start;
    for &hi in &times[..n] {
        if slope(lo) < 0. && slope(hi) >= 0. {
            let min = root(lo, hi, slope);
            // At a tangent, evaluating the gap can round to zero on an
            // entire neighborhood. Bisecting it would report a premature hit.
            let clearance = gap(min);
            if clearance == 0. {
                return Some(min);
            }
            if clearance > 0. {
                return Some(root(start, min, gap));
            }
        }
        lo = hi;
    }
    (gap(end) >= 0.).then(|| root(start, end, gap))
}

pub(super) fn eligible(Path { p, v, a }: Path, r: f64, half: V, entry: bool) -> bool {
    let dist = |q: V| norm2(std::array::from_fn(|i| (q[i].abs() - half[i]).max(0.)));
    let tolerance = (r + 1e-8).powi(2);
    let d = dist(p);
    d > tolerance
        && (entry || dist(std::array::from_fn(|i| p[i] + v[i] + a[i])) > tolerance)
        && d <= (r + length(v) + length(a)).powi(2)
}

pub(super) fn box_path(Path { p, v, a }: Path, r: f64, half: V, end: f64) -> Option<f64> {
    if a == [0.; 3] && v.iter().filter(|&&s| s != 0.).count() == 1 {
        let i = v.iter().position(|&s| s != 0.).unwrap();
        if (if v[i] > 0. { -p[i] } else { p[i] }) <= half[i] {
            return None;
        }
        let p = std::array::from_fn(|i| p[i] - p[i].clamp(-half[i], half[i]));
        return entry(Path { p, v, a }, r, 0., end);
    }
    // Each face crossing can change the closest feature. Within a span
    // the residual to the feature is itself a quadratic vector.
    let mut times = [0.; 14];
    times[1] = end;
    let mut n = 2;
    for i in 0..3 {
        for x in [p[i] - half[i], p[i] + half[i]] {
            n += cuts(&mut times[n..], x, v[i], a[i], end)
        }
    }
    times[..n].sort_unstable_by(f64::total_cmp);
    for span in times[..n].windows(2) {
        let (lo, hi) = (span[0], span[1]);
        if lo == hi {
            continue;
        }
        let t = (lo + hi) / 2.;
        let mut residual = Path { p, v, a };
        for i in 0..3 {
            let coord = p[i] + t * (v[i] + t * a[i]);
            if coord.abs() <= half[i] {
                residual.p[i] = 0.;
                residual.v[i] = 0.;
                residual.a[i] = 0.;
            } else {
                residual.p[i] -= coord.signum() * half[i]
            }
        }
        if let Some(hit) = entry(residual, r, lo, hi) {
            return Some(hit);
        }
    }
    None
}
