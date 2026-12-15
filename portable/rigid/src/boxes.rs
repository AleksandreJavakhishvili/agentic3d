//! Oriented box pairs. Project relative to B to retain precision far from
//! the world origin. The same axes serve manifolds, clearance and sweeps.
mod cylinder;
use super::{
    crossing::{Path, Sweep},
    dot,
    geometry::{add, cross, lerp, rotate, scale, sub, vec3, V},
    PAD,
};
fn sign(x: f64) -> f64 {
    if x < 0. {
        -1.
    } else {
        1.
    }
}
struct Frame {
    center: V,
    axes: [V; 3],
    half: V,
}
impl Frame {
    fn new(p: &[f64], center: V) -> Self {
        let q = [p[3], p[4], p[5], p[6]];
        let axes = std::array::from_fn(|i| {
            let mut axis = [0.; 3];
            axis[i] = 1.;
            rotate(q, axis)
        });
        Self {
            center,
            axes,
            half: vec3(&p[7..]),
        }
    }
    fn radius(&self, n: V) -> f64 {
        self.half[0] * dot(&self.axes[0], &n).abs()
            + self.half[1] * dot(&self.axes[1], &n).abs()
            + self.half[2] * dot(&self.axes[2], &n).abs()
    }
    fn edge(&self, i: usize, n: V) -> V {
        let mut p = self.center;
        for k in 0..3 {
            if k != i {
                p = add(p, self.axes[k], self.half[k] * sign(dot(&self.axes[k], &n)))
            }
        }
        p
    }
}
fn edge_point(a: &Frame, b: &Frame, i: usize, j: usize, n: V) -> V {
    let p = a.edge(i, scale(n, -1.));
    let q = b.edge(j, n);
    let (u, v) = (a.axes[i], b.axes[j]);
    let (h, k) = (a.half[i], b.half[j]);
    let d = sub(q, p);
    // Use the cross product instead of 1 - dot(u,v)^2 for nearly parallel edges.
    let w = cross(u, v);
    let s = dot(&cross(d, v), &w) / dot(&w, &w);
    let uv = dot(&u, &v);
    let t = (uv * s.clamp(-h, h) - dot(&d, &v)).clamp(-k, k);
    let closest = (dot(&d, &u) + uv * t).clamp(-h, h);
    lerp(add(p, u, closest), add(q, v, t), 0.5)
}

// A convex quad clipped by four planes has at most eight vertices.
// Allow extra storage for near-boundary roundoff and reject overflow.
#[derive(Default)]
struct Polygon {
    vertices: [V; 16],
    len: usize,
}
impl Polygon {
    fn push(&mut self, p: V) -> Option<()> {
        *self.vertices.get_mut(self.len)? = p;
        self.len += 1;
        Some(())
    }
    fn clip(&mut self, axis: V, limit: f64) -> Option<()> {
        if self.len == 0 {
            return Some(());
        }
        let mut result = Self::default();
        crate::geometry::clip(&self.vertices[..self.len], axis, limit, PAD, |p| {
            result.push(p)
        })?;
        *self = result;
        Some(())
    }
}
fn face_points(base: &Frame, inc: &Frame, index: usize, out: V, gap: f64) -> Option<Polygon> {
    let mut face = 0;
    for i in 1..3 {
        if dot(&inc.axes[i], &out).abs() > dot(&inc.axes[face], &out).abs() {
            face = i
        }
    }
    let toward = |axis: V| if dot(&axis, &out) > 0. { -1. } else { 1. };
    let center = add(
        inc.center,
        inc.axes[face],
        toward(inc.axes[face]) * inc.half[face],
    );
    let span = |k: usize| scale(inc.axes[k], inc.half[k]);
    let (u, v) = (span((face + 1) % 3), span((face + 2) % 3));
    let mut poly = Polygon::default();
    for (x, y) in [(-1., -1.), (1., -1.), (1., 1.), (-1., 1.)] {
        poly.push(add(add(center, u, x), v, y))?
    }
    for k in 0..3 {
        if k == index {
            continue;
        }
        let axis = base.axes[k];
        let offset = dot(&base.center, &axis);
        poly.clip(axis, base.half[k] + offset)?;
        poly.clip(scale(axis, -1.), base.half[k] - offset)?;
    }
    let mut contacts = Polygon::default();
    let mut best = f64::NEG_INFINITY;
    let mut deepest = base.center;
    for &p in &poly.vertices[..poly.len] {
        let depth = base.half[index] - dot(&sub(p, base.center), &out);
        if depth >= -gap {
            contacts.push(p)?
        }
        if depth > best {
            best = depth;
            deepest = p
        }
    }
    // Retain a tolerance-only corner even if clipping eliminated its face.
    if poly.len == 0 {
        let corner = sub(add(add(center, u, toward(u)), v, toward(v)), base.center);
        for k in 0..3 {
            if k != index {
                let h = base.half[k];
                deepest = add(
                    deepest,
                    base.axes[k],
                    dot(&corner, &base.axes[k]).clamp(-h, h),
                )
            }
        }
    }
    if contacts.len == 0 {
        contacts.push(deepest)?
    }
    Some(contacts)
}

#[derive(Clone, Copy)]
enum Feature {
    First(usize),
    Second(usize),
    Edges(usize, usize),
}
fn axes(a: &Frame, b: &Frame, mut visit: impl FnMut(V, Feature) -> bool) -> bool {
    for i in 0..3 {
        if !visit(a.axes[i], Feature::First(i)) {
            return false;
        }
    }
    for i in 0..3 {
        if !visit(b.axes[i], Feature::Second(i)) {
            return false;
        }
    }
    for i in 0..3 {
        for j in 0..3 {
            let n = cross(a.axes[i], b.axes[j]);
            let d = dot(&n, &n);
            if d > 1e-24 && !visit(scale(n, 1. / d.sqrt()), Feature::Edges(i, j)) {
                return false;
            }
        }
    }
    true
}

fn sweep_frames(a: &Frame, b: &Frame, path: Path, entry: bool) -> Option<f64> {
    let mut sweep = Sweep::new(path, PAD);
    if !axes(a, b, |axis, _| {
        sweep.test(axis, a.radius(axis) + b.radius(axis), 0.)
    }) {
        return None;
    }
    sweep.hit(entry)
}
pub(super) fn crossing(a: &[f64], b: &[f64], path: Path, entry: bool) -> Option<f64> {
    sweep_frames(&Frame::new(a, path.p), &Frame::new(b, [0.; 3]), path, entry)
}

// Input: operation, support gap, two (center, quaternion, half-size) rows.
// Output: normal, depth or gap, then points. Sweep mode emits axis/extent rows.
// Return 0 for a miss, 1 + point count for a hit, or the number of sweep axes.
fn solve(p: &mut [f64]) -> Option<usize> {
    if p.len() != 82
        || !p[..22].iter().all(|x| x.is_finite())
        || !matches!(p[0], 0. | 1. | 2. | 3. | 4. | 5.)
    {
        return None;
    }
    let (mode, support) = (p[0], p[1]);
    let origin = vec3(&p[12..]);
    let delta = sub(vec3(&p[2..]), origin);
    let a = Frame::new(&p[2..], delta);
    let half_b = vec3(&p[19..]);
    let min = a
        .half
        .into_iter()
        .chain(half_b)
        .fold(f64::INFINITY, f64::min);
    if min < 0. {
        return None;
    }
    // Mode 5 reuses the pose and manifold layout for a cylindrical B.
    if mode == 5. {
        let qa = p[5..9].try_into().ok()?;
        let qb = p[15..19].try_into().ok()?;
        return Some(cylinder::contact(&a, half_b, qa, qb, origin, &mut p[22..]));
    }
    let b = Frame::new(&p[12..], [0.; 3]);
    // Mode 4 consumes relative velocity and curvature directly. Mode 3
    // remains the v1 projection query for older hosts.
    if mode == 4. {
        if !matches!(support, 0. | 1.) || !p[22..28].iter().all(|x| x.is_finite()) {
            return None;
        }
        let path = Path {
            p: delta,
            v: vec3(&p[22..]),
            a: vec3(&p[25..]),
        };
        if let Some(t) = sweep_frames(&a, &b, path, support == 1.) {
            p[22] = t;
            return Some(1);
        }
        return Some(0);
    }
    let margin = PAD.max(0.006 * min);
    let mut best = f64::INFINITY;
    let mut n = [0.; 3];
    let mut feature = Feature::First(0);
    let mut count = 0;
    let hit = axes(&a, &b, |axis, f| {
        let ra = a.radius(axis);
        let rb = b.radius(axis);
        if mode == 3. {
            let at = 22 + 4 * count;
            p[at..at + 3].copy_from_slice(&axis);
            p[at + 3] = ra + rb;
            count += 1;
            return true;
        }
        let offset = dot(&delta, &axis);
        let depth = ra + rb - offset.abs();
        if mode != 2. && depth < -PAD {
            return false;
        }
        // A sweep needs the strongest separating plane. For contact, prefer
        // a nearly coplanar patch over a marginally shallower edge.
        let bias = if mode == 2. {
            0.
        } else if matches!(f, Feature::Edges(..)) {
            margin
        } else {
            PAD
        };
        let value = if mode == 2. {
            -(offset.abs() - ra - rb)
        } else {
            depth
        };
        if value < best - bias {
            best = value;
            feature = f;
            n = scale(axis, sign(offset));
        }
        true
    });
    if !hit {
        return Some(0);
    }
    if mode == 3. {
        return Some(count);
    }
    p[22..25].copy_from_slice(&n);
    p[25] = if mode == 2. { -best } else { best };
    if mode != 1. {
        return Some(1);
    }
    let gap = support.clamp(PAD, margin);
    let points = match feature {
        Feature::First(i) => face_points(&a, &b, i, scale(n, -1.), gap)?,
        Feature::Second(i) => face_points(&b, &a, i, n, gap)?,
        Feature::Edges(i, j) => {
            let mut poly = Polygon::default();
            poly.push(edge_point(&a, &b, i, j, n))?;
            poly
        }
    };
    let mid = b.radius(n) - best * 0.5;
    let mut unique = Polygon::default();
    for &point in &points.vertices[..points.len] {
        let projected = add(point, n, mid - dot(&point, &n));
        if !unique.vertices[..unique.len].iter().any(|&q| {
            let d = sub(q, projected);
            dot(&d, &d) <= PAD * PAD
        }) {
            unique.push(projected)?
        }
    }
    for (i, &point) in unique.vertices[..unique.len].iter().enumerate() {
        p[26 + 3 * i..29 + 3 * i].copy_from_slice(&add(point, origin, 1.))
    }
    Some(1 + unique.len)
}
pub fn run(p: &mut [f64]) -> i32 {
    match solve(p) {
        Some(0) => 0,
        Some(n) => {
            let end = if p[0] == 3. {
                22 + 4 * n
            } else {
                26 + 3 * (n - 1)
            };
            if p[22..end].iter().all(|x| x.is_finite()) {
                n as i32
            } else {
                -1
            }
        }
        _ => -1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn cubes(x: f64) -> [f64; 82] {
        let mut p = [0.; 82];
        p[0] = 1.;
        p[2] = x;
        for i in [2, 12] {
            p[i + 6] = 1.;
            p[i + 7..i + 10].fill(1.);
        }
        p
    }
    #[test]
    fn cylinder_face_contacts_and_rejection() {
        let mut p = cubes(0.);
        p[0] = 5.;
        p[4] = -1.75;
        p[9] = 4.;
        p[10] = 3.;
        assert_eq!(run(&mut p), 5);
        assert_eq!(&p[22..26], &[0., 0., -1., 0.25]);
        for point in p[26..38].chunks_exact(3) {
            assert_eq!(point[2], -1.);
            assert_eq!(point[0] * point[0] + point[1] * point[1], 1.);
        }
        p[4] = -2.00001;
        assert_eq!(run(&mut p), 0);
        p[19] = -1.;
        assert_eq!(run(&mut p), -1);
    }

    #[test]
    fn arbitrary_azimuth_corner_tangencies() {
        let mut p = cubes(0.);
        p[0] = 5.;
        for i in 1..64 {
            let (s, c) = libm::sincos(i as f64 * std::f64::consts::FRAC_PI_2 / 64.);
            for delta in [0., 1e-7, -1e-7] {
                p[2] = 1. + (1. + delta) * c;
                p[3] = 1. + (1. + delta) * s;
                let count = run(&mut p);
                if delta > 0. {
                    assert_eq!(count, 0)
                } else {
                    assert!(count > 1);
                    assert!((p[25] + delta).abs() < 1e-10);
                    for point in p[26..26 + 3 * (count as usize - 1)].chunks_exact(3) {
                        assert!((point[0] - c).abs() < 1e-7);
                        assert!((point[1] - s).abs() < 1e-7);
                    }
                }
            }
        }
    }

    #[test]
    fn patch_has_four_unique_points_on_the_midplane() {
        let mut p = cubes(1.75);
        assert_eq!(run(&mut p), 5);
        assert_eq!(&p[22..26], &[1., 0., 0., 0.25]);
        let mut seen = 0;
        for pt in p[26..38].chunks_exact(3) {
            assert_eq!(pt[0], 0.875);
            assert_eq!(pt[1].abs(), 1.);
            assert_eq!(pt[2].abs(), 1.);
            seen |= 1 << ((pt[1] > 0.) as usize + 2 * (pt[2] > 0.) as usize);
        }
        assert_eq!(seen, 15);
        p[0] = 0.;
        assert_eq!(run(&mut p), 1);
    }
    #[test]
    fn gap_and_slop_are_distinct() {
        let mut p = cubes(2. + PAD / 2.);
        assert_eq!(run(&mut p), 5);
        assert!(p[25] < 0.);
        p[2] = 3.;
        assert_eq!(run(&mut p), 0);
        p[0] = 2.;
        assert_eq!(run(&mut p), 1);
        assert_eq!(p[25], 1.);
        p[0] = 3.;
        assert_eq!(run(&mut p), 12);
        p[9] = -1.;
        assert_eq!(run(&mut p), -1);
        assert_eq!(run(&mut p[..81]), -1);
    }
}
