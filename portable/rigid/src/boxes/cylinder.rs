//! Box against a round cylinder. A broad containing face has an analytic
//! solution. Around edges and corners orient a 128-sided inscribed prism
//! toward the nearest point on the height-clipped box projection.
use super::{sign, Frame};
use crate::{
    crossing::poly::{rim_reach, support_feature},
    dot,
    geometry::{
        add, cross, cut, length, local, multiply, normalized, rotate, scale, spread, sub, Q, V,
    },
};
use std::sync::OnceLock;
const Z: V = [0., 0., 1.];
const SIDES: usize = 128;
const STEP: f64 = std::f64::consts::TAU / SIDES as f64;
const EPS: f64 = 1e-8;

fn emit(out: &mut [f64], n: V, depth: f64, origin: V, points: &[V]) -> usize {
    out[..3].copy_from_slice(&n);
    out[3] = depth.max(0.);
    for (dst, &point) in out[4..].chunks_exact_mut(3).zip(points) {
        dst.copy_from_slice(&add(origin, point, 1.))
    }
    1 + points.len()
}

// None requests the general solver. Some(0) is a separating plane.
fn face(a: &Frame, z: V, r: f64, h: f64, origin: V, out: &mut [f64]) -> Option<usize> {
    let mut chosen = None;
    for (i, &axis) in a.axes.iter().enumerate() {
        let extent = dot(&z, &axis).abs() * h + r * length(cross(axis, z));
        let d = dot(&a.center, &axis);
        let gap = a.half[i] - d.abs();
        if gap + extent < -EPS {
            return Some(0);
        }
        if gap < extent {
            if chosen.is_some() || gap > 0. {
                return None;
            }
            chosen = Some((i, scale(axis, sign(d)), gap + extent));
        }
    }
    let (i, n, depth) = chosen?;
    let axial = dot(&z, &n);
    let radial = add(n, z, -axial);
    let cap = scale(z, sign(axial) * h);
    if length(radial) * r < EPS {
        let points: [V; 4] = std::array::from_fn(|k| {
            add(
                cap,
                a.axes[(i + 1 + k / 2) % 3],
                if k % 2 == 0 { -r } else { r },
            )
        });
        return Some(emit(out, n, depth, origin, &points));
    }
    let side = scale(normalized(radial), r);
    if axial.abs() * h < EPS {
        Some(emit(
            out,
            n,
            depth,
            origin,
            &[add(side, z, h), add(side, z, -h)],
        ))
    } else {
        Some(emit(out, n, depth, origin, &[add(side, cap, 1.)]))
    }
}

fn radial(center: V, edges: [V; 3], h: f64) -> V {
    let mut best = f64::INFINITY;
    let mut nearest = [1., 0., 0.];
    let mut face = Vec::with_capacity(8);
    let mut scratch = Vec::with_capacity(8);
    for i in 0..3 {
        let u = edges[(i + 1) % 3];
        let v = edges[(i + 2) % 3];
        for s in [-1., 1.] {
            let c = add(center, edges[i], s);
            face.clear();
            face.extend([
                sub(sub(c, u), v),
                sub(add(c, u, 1.), v),
                add(add(c, u, 1.), v, 1.),
                add(sub(c, u), v, 1.),
            ]);
            if !cut(&mut face, &mut scratch, Z, h, 0.)
                || !cut(&mut face, &mut scratch, scale(Z, -1.), h, 0.)
            {
                continue;
            }
            for j in 0..face.len() {
                let p = face[j];
                let [dx, dy, _] = sub(face[(j + 1) % face.len()], p);
                let len = dx * dx + dy * dy;
                let t = if len == 0. {
                    0.
                } else {
                    (-(p[0] * dx + p[1] * dy) / len).clamp(0., 1.)
                };
                let (x, y) = (p[0] + dx * t, p[1] + dy * t);
                let dist = x * x + y * y;
                if dist < best {
                    best = dist;
                    nearest = if dist > 0. { [x, y, 0.] } else { [1., 0., 0.] };
                }
            }
        }
    }
    normalized(nearest)
}

pub(super) fn contact(a: &Frame, half_b: V, qa: Q, qb: Q, origin: V, out: &mut [f64]) -> usize {
    let [x, y, h] = half_b;
    let r = x.max(y);
    if let Some(count) = face(a, rotate(qb, Z), r, h, origin, out) {
        return count;
    }
    edge_contact(a, [r, h], qa, qb, origin, out)
}
fn edge_contact(a: &Frame, [r, h]: [f64; 2], qa: Q, qb: Q, origin: V, out: &mut [f64]) -> usize {
    let center = local(qb, a.center);
    let rotation = multiply([-qb[0], -qb[1], -qb[2], qb[3]], qa);
    let axes = [[1., 0., 0.], [0., 1., 0.], Z].map(|v| rotate(rotation, v));
    let edges: [V; 3] = std::array::from_fn(|i| scale(axes[i], a.half[i]));
    let eps = 1e-10 * a.half.into_iter().fold(r.max(h), f64::max);
    let mut depth = f64::INFINITY;
    let mut n = [0.; 3];
    static RIM: OnceLock<[(f64, f64); SIDES]> = OnceLock::new();
    let ring = RIM.get_or_init(|| std::array::from_fn(|i| libm::sincos(i as f64 * STEP)));
    let u = radial(center, edges, h);
    let v = cross(Z, u);
    let mut test = |axis: V| {
        let len = length(axis);
        if len < 1e-13 {
            return true;
        }
        let support = r * rim_reach(dot(&axis, &u), dot(&axis, &v), &ring[..=SIDES / 8]);
        let d = dot(&center, &axis);
        let amount = (support
            + h * axis[2].abs()
            + dot(&edges[0], &axis).abs()
            + dot(&edges[1], &axis).abs()
            + dot(&edges[2], &axis).abs()
            - d.abs())
            / len;
        if amount < -eps {
            return false;
        }
        if amount < depth - eps {
            depth = amount;
            n = scale(axis, sign(d) / len)
        }
        true
    };
    if !test(Z) || !axes.iter().all(|&axis| test(axis) && test(cross(axis, Z))) {
        return 0;
    }
    let rim = ring.map(|(s, c)| add(scale(u, c), v, s));
    for i in 0..SIDES / 2 {
        let normal = add(rim[i], rim[i + 1], 1.);
        let tangent = cross(Z, normal);
        if !test(normal) || !axes.iter().all(|&axis| test(cross(axis, tangent))) {
            return 0;
        }
    }
    let mut poly = support_feature(&rim, Z, r, h, n, eps);
    let moved = add(center, n, depth);
    let mut scratch = Vec::new();
    for (i, axis) in axes.into_iter().enumerate() {
        let offset = dot(&moved, &axis);
        if !cut(
            &mut poly,
            &mut scratch,
            axis,
            a.half[i] + offset + 4. * eps,
            0.,
        ) || !cut(
            &mut poly,
            &mut scratch,
            scale(axis, -1.),
            a.half[i] - offset + 4. * eps,
            0.,
        ) {
            return 0;
        }
    }
    let mut points = [[0.; 3]; 4];
    let count = spread(&poly, 16. * eps, &mut points);
    if count == 0 {
        return 0;
    }
    for p in &mut points[..count] {
        *p = rotate(qb, *p)
    }
    emit(out, rotate(qb, n), depth, origin, &points[..count])
}
