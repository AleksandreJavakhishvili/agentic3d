//! Local self-contact over LINEAR and STEP morph tracks. A common
//! invertible world transform preserves both intersection and rank.
use super::*;
use crate::geometry::{add, norm2, scale};
use crate::mesh_packet::{blend, integer, take, Track};

#[derive(Clone, Copy)]
struct Span {
    start: f64,
    end: f64,
    depth: usize,
}
impl Span {
    fn mid(self) -> f64 {
        (self.start + self.end) * 0.5
    }
    fn halves(self) -> Option<(Self, Self)> {
        let mid = self.mid();
        if self.depth == 0 || mid <= self.start || mid >= self.end {
            return None;
        }
        Some((
            Self {
                end: mid,
                depth: self.depth - 1,
                ..self
            },
            Self {
                start: mid,
                depth: self.depth - 1,
                ..self
            },
        ))
    }
}
fn half(a: Triangle, b: Triangle) -> Triangle {
    std::array::from_fn(|i| scale(add(a[i], b[i], 1.), 0.5))
}

enum Hit {
    Witness(f64),
    Unresolved(Span),
}
// The normal of a linearly moving triangle is a quadratic Bezier
// curve. A strictly positive projection of its three control points
// certifies that no normal on this span vanishes.
fn rank(a: Triangle, b: Triangle, s: Span, budget: &mut usize) -> Result<(), Hit> {
    *budget = budget.checked_sub(1).ok_or(Hit::Unresolved(s))?;
    let [u, v, _] = edges(a);
    let [x, y, _] = edges(b);
    let n = cross(u, v);
    let m = cross(x, y);
    if norm2(n) == 0. {
        return Err(Hit::Witness(s.start));
    }
    if norm2(m) == 0. {
        return Err(Hit::Witness(s.end));
    }
    let control = scale(add(cross(u, y), cross(x, v), 1.), 0.5);
    let err = 128. * f64::EPSILON * norm2(u).max(norm2(v)).max(norm2(x)).max(norm2(y));
    let threshold = err * norm2(n).sqrt();
    if norm2(n) > threshold && dot(&n, &m) > threshold && dot(&n, &control) > threshold {
        return Ok(());
    }
    let mid = half(a, b);
    let [i, j, _] = edges(mid);
    if norm2(cross(i, j)) == 0. {
        return Err(Hit::Witness(s.mid()));
    }
    let (l, r) = s.halves().ok_or(Hit::Unresolved(s))?;
    rank(a, mid, l, budget)?;
    rank(mid, b, r, budget)
}

// A fixed axis separating the endpoints in the same order separates
// every intermediate pose: each projected vertex difference is affine.
fn pair(
    [a, b]: [Triangle; 2],
    [c, d]: [Triangle; 2],
    s: Span,
    budget: &mut usize,
) -> Result<(), Hit> {
    *budget = budget.checked_sub(1).ok_or(Hit::Unresolved(s))?;
    let lo = Projection::new(a, b);
    let hi = Projection::new(c, d);
    let mid = [half(a, c), half(b, d)];
    let possible = axes(mid[0], mid[1], |axis| {
        let side = lo.order(axis);
        side == 0 || hi.order(axis) != side
    });
    if !possible {
        return Ok(());
    }
    if touches(a, b) {
        return Err(Hit::Witness(s.start));
    }
    if touches(c, d) {
        return Err(Hit::Witness(s.end));
    }
    if touches(mid[0], mid[1]) {
        return Err(Hit::Witness(s.mid()));
    }
    let (l, r) = s.halves().ok_or(Hit::Unresolved(s))?;
    pair([a, b], mid, l, budget)?;
    pair(mid, [c, d], r, budget)
}

fn failure(hit: Hit, s: Span, id: usize, other: Option<usize>) -> [f64; 6] {
    let (status, time, range) = match hit {
        Hit::Witness(t) => (-1., t, s),
        Hit::Unresolved(range) => (0., -1., range),
    };
    [
        status,
        id as f64,
        other.map_or(-1., |i| i as f64),
        range.start,
        range.end,
        time,
    ]
}

fn inspect(a: &[f64], b: &[f64], indices: &[f64], s: Span, budget: &mut usize) -> Option<[f64; 6]> {
    let (mut faces, _) = surface(a, indices, true);
    for f in &mut faces {
        let end = f.points(b);
        if let Err(hit) = rank(f.points(a), end, s, budget) {
            return Some(failure(hit, s, f.id, None));
        }
        for p in end {
            f.bounds.include(p)
        }
    }
    let mut nodes = Vec::new();
    let root = build(&mut nodes, &mut faces, 0);
    let mut result = None;
    let q = Query {
        faces: &faces,
        nodes: &nodes,
    };
    let status = q.visit(root, root, budget, &mut |x, y, budget| {
        if let Err(hit) = pair(
            [x.points(a), y.points(a)],
            [x.points(b), y.points(b)],
            s,
            budget,
        ) {
            result = Some(failure(hit, s, x.id.min(y.id), Some(x.id.max(y.id))));
            return Err(-3);
        }
        Ok(())
    });
    if status == Err(-2) {
        return Some([0., -1., -1., s.start, s.end, -1.]);
    }
    result
}

// [maxDepth, targets, mesh record, deltas..., weight track]
// Result: state (1 clear, -1 witness, 0 unresolved), faces, span, time.
fn solve(mut p: &[f64]) -> Option<[f64; 6]> {
    if !p.iter().all(|x| x.is_finite()) {
        return None;
    }
    let h = take(&mut p, 2)?;
    let depth = integer(h[0])?;
    let targets = integer(h[1])?;
    if depth > 20 || targets > 128 {
        return None;
    }
    let (base, indices) = meshes(&mut p, 1)?[0];
    if indices.is_empty() || indices.len() > 600_000 {
        return None;
    }
    let deltas = take(&mut p, base.len().checked_mul(targets)?)?;
    let track = Track::channels(&mut p, targets)?;
    let count = base.len() / 3;
    let times = track.times;
    if !p.is_empty()
        || times.len().checked_mul(indices.len() / 3)? > 10_000_000
        || times.len().checked_mul(count)? > 10_000_000
    {
        return None;
    }
    let mut budget = 200_000_000usize;
    let mut prev = Vec::new();
    let mut current = Vec::with_capacity(base.len());
    let mut active = Vec::new();
    for (i, &time) in times.iter().enumerate() {
        track.weights(time, &mut active);
        let Some(left) = budget.checked_sub(count * (1 + active.len())) else {
            return Some([0., -1., -1., 0., time, -1.]);
        };
        budget = left;
        current.clear();
        for (vertex, xyz) in base.chunks_exact(3).enumerate() {
            let v = blend(xyz, deltas, &active, count, vertex);
            if !v.iter().all(|x| x.is_finite() && x.abs() <= 1e30) {
                return None;
            }
            current.extend(v);
        }
        if track.step || times.len() == 1 || i > 0 {
            let held = track.step || times.len() == 1;
            let span = Span {
                start: if held { time } else { times[i - 1] },
                end: time,
                depth,
            };
            if let Some(row) = inspect(
                if held { &current } else { &prev },
                &current,
                indices,
                span,
                &mut budget,
            ) {
                return Some(row);
            }
        }
        std::mem::swap(&mut prev, &mut current);
    }
    Some([1., -1., -1., 0., 0., -1.])
}
pub fn run(p: &mut [f64]) -> i32 {
    let Some(row) = solve(p) else { return -1 };
    p[..6].copy_from_slice(&row);
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn crossing_and_collapse_between_clear_keys() {
        let a = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        let above = a.map(|v| add(v, [0., 0., 1.], 1.));
        let below = a.map(|v| add(v, [0., 0., 1.], -1.));
        let s = Span {
            start: 0.,
            end: 1.,
            depth: 12,
        };
        assert!(matches!(pair([a,above],[a,below],s,&mut 100),Err(Hit::Witness(t)) if t==0.5));
        assert!(matches!(rank(a,[a[0],a[2],a[1]],s,&mut 100),Err(Hit::Witness(t)) if t==0.5));
        assert!(pair([a, above], [below, a], s, &mut 1).is_ok());
        assert!(matches!(
            pair([a, above], [a, below.map(|v| scale(v, 2.))], s, &mut 100),
            Err(Hit::Unresolved(_))
        ));
    }
    #[test]
    fn no_clear_result_for_known_nondyadic_interior_collisions() {
        // Construct two triangles that share their centroid at an arbitrary
        // non-grid time. Their vertices follow independent affine paths.
        let mut seed = 7173u32;
        let mut rand = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed as f64 / u32::MAX as f64) * 2. - 1.
        };
        let span = Span {
            start: 0.,
            end: 1.,
            depth: 10,
        };
        for _ in 0..256 {
            let t = 0.5 + 0.48 * rand();
            let mut point = || [rand(), rand(), rand()];
            let mut triangle = || {
                let (a, b) = (point(), point());
                [a, b, scale(add(a, b, 1.), -1.)]
            };
            let hit = [triangle(), triangle()];
            let speed: [[V; 3]; 2] = std::array::from_fn(|_| std::array::from_fn(|_| point()));
            let at = |dt: f64| {
                std::array::from_fn(|i| std::array::from_fn(|j| add(hit[i][j], speed[i][j], dt)))
            };
            assert!(pair(at(-t), at(1. - t), span, &mut 10000).is_err());
        }
    }
    #[test]
    fn malformed_packet_and_static_triangle() {
        let mut packet = vec![
            8., 0., 9., 3., 0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 1., 2., 1., 1., 0.,
        ];
        for n in 0..packet.len() {
            assert_eq!(run(&mut packet[..n]), -1)
        }
        assert_eq!(run(&mut packet), 0);
        assert_eq!(packet[0], 1.);
    }
}
