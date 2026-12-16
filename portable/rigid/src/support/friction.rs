//! Contact forces in normalized pressure, shear and yaw coordinates.
//! Each extreme load split has at most one traction vector per support.
//! A convex combination of at most six splits spans the five constraints.
use super::{capacity::allocate, Point};
use crate::mesh_packet::{integer, take};

type V = [f64; 5];
const EPS: f64 = 1e-9;
fn dot(a: V, b: V) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
fn add(a: &mut V, b: V, s: f64) {
    for j in 0..5 {
        a[j] += s * b[j];
    }
}
struct Contact {
    owner: usize,
    index: usize,
    force: [f64; 3],
}
struct Atom {
    delta: V,
    weight: f64,
    contacts: Vec<Contact>,
}

// Project the origin onto the active affine span by twice-orthogonalized QR.
fn affine(active: &[Atom]) -> Option<([f64; 6], V)> {
    let origin = active[0].delta;
    let mut q = [[0.; 5]; 5];
    let mut r = [[0.; 5]; 5];
    let mut w = [0.; 6];
    for (j, atom) in active.iter().skip(1).enumerate() {
        let mut d = atom.delta;
        add(&mut d, origin, -1.);
        for _ in 0..2 {
            for i in 0..j {
                let t = dot(q[i], d);
                add(&mut d, q[i], -t);
                r[j][i] += t;
            }
        }
        let len = dot(d, d).sqrt();
        if len < 1e-13 || !len.is_finite() {
            return None;
        }
        r[j][j] = len;
        q[j] = d.map(|x| x / len);
        w[j + 1] = -dot(q[j], origin);
    }
    for j in (0..active.len() - 1).rev() {
        w[j + 1] /= r[j][j];
        for i in 0..j {
            w[i + 1] -= r[j][i] * w[j + 1];
        }
    }
    w[0] = 1. - w[1..].iter().sum::<f64>();
    // Near a boundary the weighted deltas nearly cancel. Reproject onto
    // the normal space so rounding along the active span cannot steer the
    // next search back to a nearly dependent contact.
    let mut projected = origin;
    for _ in 0..2 {
        for &axis in &q[..active.len() - 1] {
            let t = dot(projected, axis);
            add(&mut projected, axis, -t);
        }
    }
    Some((w, projected))
}
fn reduce(active: &mut Vec<Atom>) -> Option<V> {
    while !active.is_empty() {
        let (w, projected) = affine(active)?;
        let mut step = 1.;
        let mut remove = None;
        for (i, a) in active.iter().enumerate() {
            if w[i] < 0. {
                let t = a.weight / (a.weight - w[i]);
                if t <= step {
                    step = t;
                    remove = Some(i);
                }
            }
        }
        for (a, v) in active.iter_mut().zip(w) {
            a.weight = (a.weight * (1. - step) + v * step).max(0.);
        }
        if let Some(i) = remove {
            active.remove(i);
        } else {
            return Some(projected);
        }
    }
    None
}

// Packet: pressure xy, normal force, shear xy, yaw about pressure, friction,
// radius, patch count, then [maximum fraction, vertex count, world xy...]*.
// Result: status (1 feasible, -1 separated, 0 unresolved), residual or gap,
// separator[5], contact count, then [patch, vertex, fx, fy, fz]*.
// Separation replaces contacts with a threshold and one lower bound per patch.
fn solve(mut data: &[f64]) -> Option<Vec<f64>> {
    let h = take(&mut data, 9)?;
    let (normal, mu, radius) = (h[2], h[6], h[7]);
    let capacity = normal * mu;
    let count = integer(h[8])?;
    if !(1..=64).contains(&count)
        || normal <= 0.
        || mu < 0.
        || radius <= 0.
        || !(capacity * radius).is_finite()
    {
        return None;
    }
    if capacity == 0. && h[3..6].iter().any(|&x| x != 0.) {
        return None;
    }
    let target = if capacity == 0. {
        [0.; 5]
    } else {
        [
            0.,
            0.,
            h[3] / capacity,
            h[4] / capacity,
            h[5] / (capacity * radius),
        ]
    };
    if !target.iter().all(|v| v.is_finite()) {
        return None;
    }
    let mut patches = Vec::new();
    let mut caps = Vec::new();
    let mut budget = 4096usize;
    for _ in 0..count {
        let head = take(&mut data, 2)?;
        let n = integer(head[1])?;
        budget = budget.checked_sub(n)?;
        if !(0.0..=1.0).contains(&head[0]) {
            return None;
        }
        caps.push(head[0]);
        let points: Vec<Point> = take(&mut data, n * 2)?
            .chunks_exact(2)
            .map(|p| [(p[0] - h[0]) / radius, (p[1] - h[1]) / radius])
            .collect();
        patches.push(points);
    }
    let mut direction = target.map(|x| -x);
    let mut active = Vec::with_capacity(6);
    for _ in 0..128 {
        let mut ranked = Vec::new();
        let mut minima = [0.; 64];
        for (owner, patch) in patches.iter().enumerate() {
            if caps[owner] == 0. {
                continue;
            }
            let mut best = f64::INFINITY;
            let mut choice = None;
            for (index, &[x, y]) in patch.iter().enumerate() {
                let a = direction[2] - y * direction[4];
                let b = direction[3] + x * direction[4];
                let len = if mu == 0. { 0. } else { a.hypot(b) };
                let score = x * direction[0] + y * direction[1] - len;
                if !score.is_finite() {
                    return None;
                }
                if score >= best {
                    continue;
                }
                best = score;
                let (u, v) = if len > 0. {
                    (-a / len, -b / len)
                } else {
                    (0., 0.)
                };
                choice = Some((index, [x, y, u, v, x * v - y * u]));
            }
            if let Some(c) = choice {
                minima[owner] = best;
                ranked.push((owner, c, -best));
            }
        }
        let mut delta = target.map(|v| -v);
        let mut contacts = Vec::new();
        for (owner, fraction, (index, point)) in allocate(ranked, &caps)? {
            add(&mut delta, point, fraction);
            contacts.push(Contact {
                owner,
                index,
                force: [
                    point[2] * capacity * fraction,
                    point[3] * capacity * fraction,
                    normal * fraction,
                ],
            });
        }
        let gap = dot(direction, delta);
        let norm = dot(direction, direction).sqrt();
        if gap > EPS * norm {
            let mut out = vec![-1., gap / norm];
            out.extend(direction.map(|x| x / norm));
            out.push(0.);
            // The marginal patch defines a dual threshold. Round every
            // score down so exact arithmetic can certify the cone bound.
            let threshold = minima[contacts.last()?.owner] / norm;
            out.push(threshold);
            out.extend(minima[..count].iter().map(|x| x / norm - 1e-12));
            return Some(out);
        }
        active.push(Atom {
            weight: 0.,
            delta,
            contacts,
        });
        direction = reduce(&mut active)?;
        // Verify the actual contact combination independently of the search direction.
        let mut combined = [0.; 5];
        let mut sum = 0.;
        for a in &active {
            add(&mut combined, a.delta, a.weight);
            sum += a.weight;
        }
        let residual = dot(combined, combined).sqrt();
        if residual <= EPS && (sum - 1.).abs() <= EPS {
            let mut out = vec![1., residual, 0., 0., 0., 0., 0., 0.];
            for a in &active {
                if a.weight == 0. {
                    continue;
                }
                for c in &a.contacts {
                    out.extend([c.owner as f64, c.index as f64]);
                    out.extend(c.force.map(|f| f * a.weight));
                    out[7] += 1.;
                }
            }
            return Some(out);
        }
        if active.len() >= 6 {
            break;
        }
    }
    None
}
pub fn run(packet: &mut [f64]) -> i32 {
    if packet.len() < 9 || !packet.iter().all(|v| v.is_finite()) {
        return -1;
    }
    let Some(result) = solve(packet) else {
        packet[0] = 0.;
        return 0;
    };
    if result.len() > packet.len() || !result.iter().all(|v| v.is_finite()) {
        return -1;
    }
    packet[..result.len()].copy_from_slice(&result);
    0
}
