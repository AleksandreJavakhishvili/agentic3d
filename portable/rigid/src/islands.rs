//! Stable breadth-first constraint islands. A zero endpoint is a fixed or
//! deliberately omitted body and must never connect otherwise separate rows.
use crate::LIMIT;

const LINKED: u8 = 1;
const DRIVEN: u8 = 2;
const TRANSIENT: u8 = 4;
const END: usize = usize::MAX;

#[derive(Default)]
struct Scratch {
    heads: Vec<usize>,
    next: Vec<usize>,
    visited: Vec<bool>,
    order: Vec<usize>,
    groups: Vec<usize>,
}

thread_local! {
    static WORK: std::cell::RefCell<Scratch> = std::cell::RefCell::default();
}

// Input triples are two dense endpoint IDs and row flags. Output is a
// permutation of n row indices followed by (length, kind) for each island.
// Kinds 0, 1 and 2 mean independent, joint-linked and refinement candidate.
pub fn run(packet: &mut [f64]) -> i32 {
    let n = packet.len() / 3;
    if n > LIMIT || n * 3 != packet.len() {
        return -1;
    }
    WORK.with_borrow_mut(|work| {
        let count = work.group(n, |i| [packet[3 * i], packet[3 * i + 1], packet[3 * i + 2]]);
        if count >= 0 {
            for (to, &from) in packet.iter_mut().zip(work.order.iter().chain(&work.groups)) {
                *to = from as f64;
            }
        }
        count
    })
}

// Reuse the candidate rule with joint membership as LINKED and nonzero
// residual as DRIVEN. Replace residual flags with signed one-based indices.
// A negative index begins a new component. The return value is the used length.
pub(super) fn corrections(
    flags: &mut [f64],
    joints: usize,
    endpoints: impl Fn(usize) -> [f64; 2],
) -> Option<usize> {
    if flags.len() > LIMIT {
        return None;
    }
    WORK.with_borrow_mut(|work| {
        let count = work.group(flags.len(), |i| {
            let [a, b] = endpoints(i);
            let kind =
                if i < joints { LINKED } else { 0 } | if flags[i] != 0. { DRIVEN } else { 0 };
            [a, b, kind as f64]
        });
        if count < 0 {
            return None;
        }
        let (mut start, mut used) = (0, 0);
        for group in work.groups.chunks_exact(2) {
            let end = start + group[0];
            if group[1] == 2 {
                for &index in &work.order[start..end] {
                    flags[used] = (index + 1) as f64;
                    used += 1;
                }
                flags[used - group[0]] *= -1.;
            }
            start = end;
        }
        Some(used)
    })
}

pub(super) fn permutation(
    order: &mut [usize],
    endpoints: impl Fn(usize) -> [usize; 2],
) -> Option<()> {
    let mut at = 0;
    visit(order.len(), endpoints, |group| {
        order[at..at + group.len()].copy_from_slice(group);
        at += group.len();
    })
}

pub(super) fn visit(
    n: usize,
    endpoints: impl Fn(usize) -> [usize; 2],
    mut visit: impl FnMut(&[usize]),
) -> Option<()> {
    if n > LIMIT {
        return None;
    }
    WORK.with_borrow_mut(|work| {
        if work.group(n, |i| {
            let [a, b] = endpoints(i);
            [a as f64, b as f64, 0.]
        }) < 0
        {
            return None;
        }
        let mut at = 0;
        for pair in work.groups.chunks_exact(2) {
            visit(&work.order[at..at + pair[0]]);
            at += pair[0];
        }
        Some(())
    })
}

impl Scratch {
    fn group(&mut self, n: usize, get: impl Fn(usize) -> [f64; 3]) -> i32 {
        self.heads.clear();
        self.heads.resize(2 * n + 1, END);
        self.next.resize(2 * n, END);
        self.visited.clear();
        self.visited.resize(n, false);
        self.order.clear();
        // Prepend in reverse so each endpoint's adjacency list follows
        // original row order, including parallel contacts on the same pair.
        for i in (0..n).rev() {
            let row = get(i);
            if !(0. ..=7.).contains(&row[2]) || row[2].fract() != 0. {
                return -1;
            }
            for side in 0..2 {
                let value = row[side];
                if value < 0. || value > (2 * n) as f64 || value.fract() != 0. {
                    return -1;
                }
                let id = value as usize;
                if id != 0 {
                    let slot = 2 * i + side;
                    self.next[slot] = self.heads[id];
                    self.heads[id] = slot;
                }
            }
        }
        self.groups.clear();
        for start in 0..n {
            if self.visited[start] {
                continue;
            }
            let first = self.order.len();
            let mut cursor = first;
            self.visited[start] = true;
            self.order.push(start);
            let mut flags = 0;
            while cursor < self.order.len() {
                let row = self.order[cursor];
                let entry = get(row);
                flags |= entry[2] as u8;
                for side in 0..2 {
                    let id = entry[side] as usize;
                    let mut slot = std::mem::replace(&mut self.heads[id], END);
                    while slot != END {
                        let neighbor = slot / 2;
                        if !self.visited[neighbor] {
                            self.visited[neighbor] = true;
                            self.order.push(neighbor);
                        }
                        slot = self.next[slot];
                    }
                }
                cursor += 1;
            }
            let len = cursor - first;
            let kind = if flags & LINKED == 0 {
                0
            } else if len >= 2 && flags & (DRIVEN | TRANSIENT) == DRIVEN {
                2
            } else {
                1
            };
            // Defer overwriting input until all endpoints have been visited.
            self.groups.extend([len, kind]);
        }
        (self.groups.len() / 2) as i32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_packets_do_not_write_partial_permutations() {
        for mut p in [
            vec![0.],
            vec![1., -1., 0.],
            vec![0., 0.5, 1.],
            vec![3., 0., 0.],
            vec![0., 1., 8.],
            vec![0., 1., 0., 1., f64::INFINITY, 0.],
        ] {
            let saved = p.clone();
            assert_eq!(run(&mut p), -1);
            assert_eq!(p, saved);
        }
        assert_eq!(run(&mut [f64::NAN, 0., 0.]), -1);
        assert_eq!(run(&mut vec![0.; 3 * (LIMIT + 1)]), -1);
        assert_eq!(run(&mut []), 0);
    }

    #[test]
    fn full_capacity_hub_then_disconnected_then_chain() {
        let mut p = vec![0.; 3 * LIMIT];
        for (i, row) in p.chunks_exact_mut(3).enumerate() {
            row[0] = 1.;
            row[1] = (i + 2) as f64;
        }
        p[2] = 3.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(&p[LIMIT..LIMIT + 2], &[LIMIT as f64, 2.]);
        assert!(p[..LIMIT].iter().enumerate().all(|(i, &x)| i as f64 == x));
        p.fill(0.);
        assert_eq!(run(&mut p), LIMIT as i32);
        assert!(p[LIMIT..].chunks_exact(2).all(|pair| pair == [1., 0.]));
        for (i, row) in p.chunks_exact_mut(3).enumerate() {
            row.copy_from_slice(&[(i + 1) as f64, (i + 2) as f64, 0.]);
        }
        p[2] = 3.;
        *p.last_mut().unwrap() = 4.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(&p[LIMIT..LIMIT + 2], &[LIMIT as f64, 1.]);
    }
}
