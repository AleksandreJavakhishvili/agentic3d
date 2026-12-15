//! Conservative advancement on a sequence of separating planes.
//! Queries use cylinder-local coordinates, with the cylinder along Z.
use super::Path;
use crate::{
    dot,
    geometry::{add, length, scale, vec3, V},
    hypot, sphere,
};

pub(super) fn advance(
    path: Path,
    entry: bool,
    margin: f64,
    plane: impl Fn(V) -> (f64, V),
) -> Result<Option<f64>, ()> {
    let sample = |t: f64| plane(add(add(path.p, path.v, t), path.a, t * t));
    if !entry && sample(1.).0 <= margin {
        return Ok(None);
    }
    let (mut gap, mut n) = sample(0.);
    if gap <= margin || gap > length(path.v) + length(path.a) {
        return Ok(None);
    }
    let mut t = 0.;
    for _ in 0..96 {
        let a = dot(&n, &path.a);
        let closing = -dot(&n, &path.v) - 2. * t * a;
        if closing <= 0. && a >= 0. {
            return Ok(None);
        }
        let disc = closing * closing - 4. * a * gap;
        if disc < 0. {
            return Ok(None);
        }
        let speed = disc.sqrt();
        let step = if closing >= 0. {
            2. * gap / (closing + speed)
        } else {
            (closing - speed) / (2. * a)
        };
        if t + step >= 1. {
            return Ok(None);
        }
        if !(step > 0. && t + step > t) {
            break;
        }
        t += step;
        (gap, n) = sample(t);
        if gap <= 1e-14 {
            return Ok(Some(t));
        }
    }
    if t > 0. && gap < margin / 2. {
        Ok(Some(t))
    } else {
        Err(())
    }
}

// A sphere rounds the rim, a parallel cylinder adds radius and half-height,
// and an aligned box expands the base by an axis-aligned rectangle.
pub(super) fn aligned(p: &[f64]) -> impl Fn(V) -> (f64, V) {
    let [r, h, round, x, y]: [f64; 5] = p[..5].try_into().unwrap();
    move |mut q| {
        q[0] -= q[0].clamp(-x, x);
        q[1] -= q[1].clamp(-y, y);
        let hit = sphere::cylinder(q, r, h);
        (-hit.depth - round, hit.normal)
    }
}

// Project the box clipped to the cap slab. Test each potential supporting
// line against both full solids, including the cap/edge intersections.
pub(super) fn oblique(p: &[f64]) -> impl Fn(V) -> (f64, V) {
    let (r, h) = (p[0], p[1]);
    let edges: [V; 3] = std::array::from_fn(|i| vec3(&p[2 + 3 * i..]));
    let groups: [[V; 4]; 3] = std::array::from_fn(|i| {
        let u = edges[(i + 1) % 3];
        let v = edges[(i + 2) % 3];
        [
            add(scale(u, -1.), v, -1.),
            add(u, v, -1.),
            add(u, v, 1.),
            add(scale(u, -1.), v, 1.),
        ]
    });
    move |center| {
        let mut gap = f64::NEG_INFINITY;
        let mut normal = [0.; 3];
        let mut test = |n: V| {
            let len = length(n);
            if len == 0. {
                return;
            }
            let d = dot(&center, &n);
            let reach = r * hypot(n[0], n[1])
                + h * n[2].abs()
                + dot(&edges[0], &n).abs()
                + dot(&edges[1], &n).abs()
                + dot(&edges[2], &n).abs();
            let separation = (d.abs() - reach) / len;
            if separation > gap {
                gap = separation;
                normal = scale(n, if d < 0. { -1. / len } else { 1. / len })
            }
        };
        test([0., 0., 1.]);
        for e in edges {
            test(e);
            test([-e[1], e[0], 0.])
        }
        for (i, [dx, dy, dz]) in edges.into_iter().enumerate() {
            for m in groups[i] {
                let [x, y, z] = add(center, m, 1.);
                if i == 0 {
                    test([x + dx, y + dy, 0.]);
                    test([x - dx, y - dy, 0.]);
                }
                if dz == 0. {
                    continue;
                }
                for cap in [-h, h] {
                    // Scale by dz to avoid division near horizontal edges.
                    let u = x * dz + (cap - z) * dx;
                    let w = y * dz + (cap - z) * dy;
                    test([u * dz, w * dz, -u * dx - w * dy]);
                }
            }
        }
        (gap, normal)
    }
}
