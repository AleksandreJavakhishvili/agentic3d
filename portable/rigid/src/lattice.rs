//! Local-space axial links, SI units. One XPBD multiplier per link per step.
//! Zero inverse mass marks a prescribed node. The packet stays resident in
//! the caller's native or WASM buffer between ticks.
use crate::geometry::{add, length, scale, sub, vec3};

const NODE: usize = 13; // position, velocity, inverse mass, prescribed target, previous
const LINK: usize = 10; // endpoints, rest, stiffness, yield, flow rate, fracture, lambda, broken, strain
pub fn run(p: &mut [f64]) -> i32 {
    let Some((h, data)) = p.split_first_chunk_mut::<8>() else {
        return -1;
    };
    let (n, m, iterations) = (h[0] as usize, h[1] as usize, h[2] as usize);
    let (dt, damping) = (h[3], h[4]);
    if n == 0
        || n > 65536
        || m > 262144
        || iterations == 0
        || iterations > 64
        || n as f64 != h[0]
        || m as f64 != h[1]
        || iterations as f64 != h[2]
        || data.len() != NODE * n + LINK * m
        || dt <= 0.
        || dt > 1.
        || damping < 0.
        || !h.iter().chain(data.iter()).all(|v| v.is_finite())
    {
        return -1;
    }
    let (nodes, edges) = data.split_at_mut(n * NODE);
    if nodes.chunks_exact(NODE).any(|p| p[6] < 0.) {
        return -1;
    }
    for e in edges.chunks_exact(LINK) {
        if e[..2]
            .iter()
            .any(|&x| x < 0. || x >= n as f64 || x.fract() != 0.)
            || e[0] == e[1]
            || e[2] <= 0.
            || e[3] <= 0.
            || e[4] < 0.
            || e[5] < 0.
            || e[6] <= 0.
            || !matches!(e[8], 0. | 1.)
        {
            return -1;
        }
    }
    let gravity = vec3(&h[5..]);
    let drag = libm::exp(-dt * damping);
    for p in nodes.chunks_exact_mut(NODE) {
        let x = vec3(p);
        let next = if p[6] == 0. {
            vec3(&p[7..])
        } else {
            add(x, add(scale(vec3(&p[3..]), drag), gravity, dt), dt)
        };
        p[10..13].copy_from_slice(&x);
        p[..3].copy_from_slice(&next);
    }
    for e in edges.chunks_exact_mut(LINK) {
        e[7] = 0.;
    }
    for pass in 0..iterations {
        // Reverse alternate sweeps to reduce the bias of edge ordering.
        for j in 0..m {
            let i = if pass % 2 == 0 { j } else { m - 1 - j };
            let e = &mut edges[i * LINK..];
            if e[8] != 0. {
                continue;
            }
            let a = e[0] as usize * NODE;
            let b = e[1] as usize * NODE;
            let d = sub(vec3(&nodes[b..]), vec3(&nodes[a..]));
            let len = length(d);
            // A predicted collapse can bring both endpoints to the exact
            // same coordinate. Use the previous direction for that step.
            let direction = if len > 1e-12 {
                scale(d, 1. / len)
            } else {
                let old = sub(vec3(&nodes[b + 10..]), vec3(&nodes[a + 10..]));
                let l = length(old);
                if l > 1e-12 {
                    scale(old, 1. / l)
                } else {
                    [1., 0., 0.]
                }
            };
            let compliance = 1. / (dt * dt * e[3]);
            let delta =
                (e[2] - len - compliance * e[7]) / (nodes[a + 6] + nodes[b + 6] + compliance);
            e[7] += delta;
            for k in 0..3 {
                let u = direction[k] * delta;
                nodes[a + k] -= u * nodes[a + 6];
                nodes[b + k] += u * nodes[b + 6];
            }
        }
    }
    let mut broken = 0;
    for e in edges.chunks_exact_mut(LINK) {
        if e[8] == 0. {
            let a = vec3(&nodes[e[0] as usize * NODE..]);
            let b = vec3(&nodes[e[1] as usize * NODE..]);
            let len = length(sub(a, b));
            let strain = len / e[2] - 1.;
            e[9] = strain;
            // Tensile failure is irreversible. Plastic strain relaxes only
            // beyond yield, at a rate independent of the iteration count.
            if strain >= e[6] {
                e[8] = 1.;
            } else if strain.abs() > e[4] && e[5] > 0. {
                let target = len / (1. + strain.signum() * e[4]);
                e[2] = (e[2] + (target - e[2]) * (-libm::expm1(-e[5] * dt))).max(1e-9);
            }
        }
        broken += e[8] as i32;
    }
    for p in nodes.chunks_exact_mut(NODE) {
        let v = scale(sub(vec3(p), vec3(&p[10..])), 1. / dt);
        p[3..6].copy_from_slice(&v);
    }
    if data.iter().all(|v| v.is_finite()) {
        broken
    } else {
        -1
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn single_spring_implicit_solution_and_invalid_indices() {
        let mut p = vec![0.; 8 + NODE * 2 + LINK];
        p[..4].copy_from_slice(&[2., 1., 8., 0.1]);
        let free = 8 + NODE;
        p[free] = 2.;
        p[free + 6] = 1.;
        let edge = free + NODE;
        p[edge..edge + 7].copy_from_slice(&[0., 1., 1., 100., 1., 0., 3.]);
        assert_eq!(run(&mut p), 0);
        // m/(m+k dt²) = 1/2. The free end loses half the initial excess.
        assert!((p[free] - 1.5).abs() < 1e-12);
        assert!((p[free + 3] + 5.).abs() < 1e-12);
        p[edge] = 2.;
        assert_eq!(run(&mut p), -1);
        assert_eq!(run(&mut p[..7]), -1);
    }
}
