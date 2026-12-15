//! One ordered fiber collision pass per call. Position corrections are
//! sequential. Free velocities update in place. Coupled roots consume
//! ordered witnesses before length constraints run, using fixed roots.
mod bounds;
mod contact;
use crate::geometry::{add, normalized, scale, sub, vec3, V};
use contact::Links;
use std::cell::RefCell;

use crate::fibers::{JOINT, ROOT, STRIDE, TIP};
const HEADER: usize = 20;
fn end(i: usize) -> usize {
    if i & 1 == 0 {
        ROOT
    } else {
        TIP
    }
}
fn point(data: &[f64], i: usize, k: usize) -> V {
    vec3(&data[i / 2 * STRIDE + k..])
}
fn displace(data: &mut [f64], i: usize, k: usize, n: V, w: f64) {
    let p = add(point(data, i, k), n, w);
    let o = i / 2 * STRIDE + k;
    data[o..o + 3].copy_from_slice(&p);
}
fn speed(data: &[f64], old: &[f64], vel: &[f64], i: usize, t: f64, n: V) -> f64 {
    let k = i / 2 * 6;
    let v = if i & 1 == 1 {
        vec3(&vel[k + 3..])
    } else {
        sub(point(data, i, ROOT), point(old, i, ROOT))
    };
    crate::dot(&vel[k..], &n) * (1. - t) + crate::dot(&v, &n) * t
}
fn impulse(vel: &mut [f64], i: usize, n: V, mid: f64, tip: f64) {
    let k = i / 2 * 6;
    for axis in 0..3 {
        vel[k + axis] += mid * n[axis];
        if tip != 0. {
            vel[k + 3 + axis] += tip * n[axis];
        }
    }
}
fn links(data: &[f64], i: usize, j: usize) -> Links {
    let a = point(data, i, JOINT);
    let b = point(data, j, JOINT);
    Links {
        u: sub(point(data, i, end(i)), a),
        v: sub(point(data, j, end(j)), b),
        w: sub(a, b),
    }
}
#[derive(Clone, Copy)]
struct Layer {
    start: usize,
    radius: f64,
    inv: f64,
    own: bool,
    ccd: bool,
    iterations: f64,
    velocity: bool,
}
#[derive(Default)]
struct Scratch {
    bounds: bounds::Bounds,
    owners: Vec<usize>,
    layers: Vec<Layer>,
}
thread_local! {static SCRATCH:RefCell<Scratch>=RefCell::new(Scratch::default());}

// [layer count, strand count, pass (-1 inspect), continuous, reactions],
// 20 per layer (7 settings, 13 results), current nodes, optional previous
// nodes, touched flags, then 6 velocity components per strand for free
// sweeps or 8 doubles per coupled root velocity witness.
// -2 requests a larger event tail. Retry with the original nodes and flags.
pub fn run(p: &mut [f64]) -> i32 {
    SCRATCH.with_borrow_mut(|scratch| scratch.solve(p).unwrap_or_else(|code| code))
}
impl Scratch {
    fn solve(&mut self, p: &mut [f64]) -> Result<i32, i32> {
        if p.len() < 5 {
            return Err(-1);
        }
        let (groups, n, pass, continuous, reaction) =
            (p[0] as usize, p[1] as usize, p[2], p[3] != 0., p[4] != 0.);
        if p[..5].iter().any(|x| !x.is_finite() || x.fract() != 0.)
            || groups == 0
            || n == 0
            || groups > n
            || n > p.len() / STRIDE
            || p.len() < 5 + HEADER * groups + n * (1 + STRIDE * (1 + continuous as usize))
        {
            return Err(-1);
        }
        let (rows, rest) = p[5..].split_at_mut(groups * HEADER);
        let (data, rest) = rest.split_at_mut(n * STRIDE);
        let (old, rest) = rest.split_at_mut(if continuous { n * STRIDE } else { 0 });
        let (touched, events) = rest.split_at_mut(n);
        let inspect = pass < 0.;
        let velocity = pass == 0.;
        let sweep = continuous && velocity;
        if sweep && !reaction && events.len() < 6 * n {
            return Err(-1);
        }
        self.layers.clear();
        self.owners.clear();
        for (id, row) in rows.chunks_exact_mut(HEADER).enumerate() {
            let count = row[0] as usize;
            if count as f64 != row[0]
                || count > n - self.owners.len()
                || row[..7].iter().any(|x| !x.is_finite())
                || row[1] <= 0.
                || row[2] <= 0.
            {
                return Err(-1);
            }
            self.layers.push(Layer {
                start: self.owners.len() * 2,
                radius: row[1],
                inv: row[2],
                own: row[3] != 0.,
                ccd: row[4] != 0.,
                iterations: row[5],
                velocity: row[6] != 0.,
            });
            self.owners.resize(self.owners.len() + count, id);
            row[7..].fill(0.);
            row[10] = 1.;
        }
        if self.owners.len() != n {
            return Err(-1);
        }
        self.bounds
            .build(data, sweep.then_some(&*old), &self.owners, &self.layers);
        let mut used = 0;
        self.bounds.visit(|i, j| {
            let (l, r) = (self.owners[i / 2], self.owners[j / 2]);
            let (a, b) = (self.layers[l], self.layers[r]);
            if (l == r && !a.own) || pass >= a.iterations || pass >= b.iterations {
                return Ok(());
            }
            let initial = (sweep && (a.ccd || b.ccd)).then(|| links(old, i, j));
            let hit = links(data, i, j).contact(initial, a.radius, b.radius);
            let ids = &[l, r][..if l == r { 1 } else { 2 }];
            if hit.limited {
                for &k in ids {
                    rows[k * HEADER + 9] += 1.
                }
            }
            if hit.deficit <= 0. {
                return Ok(());
            }
            let (s, t) = (hit.s, hit.t);
            if inspect {
                for &k in ids {
                    let row = &mut rows[k * HEADER..][..HEADER];
                    row[11] += 1.;
                    if l != r {
                        row[12] += 1.
                    }
                    if hit.deficit > row[13] {
                        let (first, second, x, y, other) = if k == l {
                            (i - a.start, j - b.start, s, t, r)
                        } else {
                            (j - b.start, i - a.start, t, s, l)
                        };
                        row[13..].copy_from_slice(&[
                            hit.deficit,
                            first as f64,
                            second as f64,
                            x,
                            y,
                            other as f64,
                            hit.depth,
                        ]);
                    }
                }
                return Ok(());
            }
            if let Some(f) = hit.fraction {
                for &k in ids {
                    rows[k * HEADER + 8] += 1.;
                    rows[k * HEADER + 10] = rows[k * HEADER + 10].min(f);
                }
            }
            let (p, q) = (1. - s, 1. - t);
            let (x, y) = (
                if i & 1 == 1 { s } else { 0. },
                if j & 1 == 1 { t } else { 0. },
            );
            let (left, right) = if a.inv == b.inv {
                (1., 1.)
            } else {
                (a.inv, b.inv)
            };
            let mass = left * p * p + right * q * q + left * x * x + right * y * y;
            let mut normal = hit.normal;
            if hit.fraction.is_some() && !reaction && a.velocity && b.velocity {
                let approach =
                    speed(data, old, events, i, s, normal) - speed(data, old, events, j, t, normal);
                if approach < 0. {
                    let amount = -approach / mass;
                    impulse(events, i, normal, left * p * amount, left * x * amount);
                    impulse(events, j, normal, -right * q * amount, -right * y * amount);
                }
            } else if velocity && reaction && a.velocity && b.velocity {
                if events.len() < used + 8 {
                    return Err(-2);
                }
                if hit.fraction.is_none() {
                    normal = normalized(normal)
                }
                events[used..used + 8].copy_from_slice(&[
                    i as f64, j as f64, s, t, normal[0], normal[1], normal[2], mass,
                ]);
                used += 8;
            }
            let push = scale(normalized(normal), hit.correction / mass);
            displace(data, i, JOINT, push, left * p);
            displace(data, j, JOINT, push, -right * q);
            if x != 0. {
                displace(data, i, TIP, push, left * x)
            }
            if y != 0. {
                displace(data, j, TIP, push, -right * y)
            }
            for (id, owner) in [(i / 2, l), (j / 2, r)] {
                if touched[id] == 0. {
                    rows[owner * HEADER + 11] += 1.;
                    touched[id] = 1.;
                }
            }
            rows[l * HEADER + 7] = 1.;
            rows[r * HEADER + 7] = 1.;
            Ok(())
        })?;
        Ok((used / 8) as i32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn crossing() -> Vec<f64> {
        let mut p = vec![0.; 25 + 4 * STRIDE + 2 + 12];
        p[..12].copy_from_slice(&[1., 2., 0., 1., 0., 2., 0.25, 1., 1., 1., 1., 1.]);
        // Two perpendicular links pass through each other in one tick.
        for (j, z) in [(25, 1.), (25 + STRIDE * 2, -1.)] {
            for (k, x) in [(2, -1.), (14, 0.), (20, 1.)] {
                p[j + k..j + k + 3].copy_from_slice(&[x, 0., z]);
                p[j + STRIDE + k..j + STRIDE + k + 3].copy_from_slice(&[0., x, 0.]);
            }
        }
        let v = p.len() - 12;
        p[v + 2] = 2.;
        p[v + 5] = 2.;
        p
    }
    #[test]
    fn swept_pair_transfers_velocity_and_keeps_roots() {
        let mut p = crossing();
        let initial = p.clone();
        assert_eq!(run(&mut p), 0);
        assert!(p[13] > 0.);
        assert!((p[15] - 0.25).abs() < 1e-7);
        let v = p.len() - 12;
        assert_eq!(&p[v - 2..v], &[1., 1.]);
        // All four link combinations share the middle nodes. After
        // projection later contacts can also involve the tips and pins.
        assert!(p[v + 2] < 1. && p[v + 8] > 1.);
        for axis in 0..3 {
            assert!((p[v + axis] + p[v + 6 + axis] - initial[v + axis]).abs() < 1e-10);
        }
        for pos in [27, 27 + STRIDE] {
            assert_eq!(p[pos..pos + 3], initial[pos..pos + 3]);
        }
    }
    #[test]
    fn reject_short_or_inconsistent_groups_and_report_event_capacity() {
        let mut p = crossing();
        let n = p.len();
        assert_eq!(run(&mut p[..n - 1]), -1);
        p[4] = 1.;
        assert_eq!(run(&mut p[..n - 12]), -2);
        p[5] = 1.5;
        assert_eq!(run(&mut p), -1);
        p[5] = 3.;
        assert_eq!(run(&mut p), -1);
    }
}
