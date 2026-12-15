//! Shared world-space vector and quaternion operations.
pub(super) type V = [f64; 3];
pub(super) type Q = [f64; 4];
pub(super) fn vec3(p: &[f64]) -> V {
    [p[0], p[1], p[2]]
}
pub(super) fn add(v: V, a: V, scale: f64) -> V {
    std::array::from_fn(|i| v[i] + a[i] * scale)
}
pub(super) fn rotate([x, y, z, w]: Q, [a, b, c]: V) -> V {
    let (u, v, t) = (
        2. * (y * c - z * b),
        2. * (z * a - x * c),
        2. * (x * b - y * a),
    );
    [
        a + w * u + y * t - z * v,
        b + w * v + z * u - x * t,
        c + w * t + x * v - y * u,
    ]
}
pub(super) fn sub(a: V, b: V) -> V {
    add(a, b, -1.)
}
pub(super) fn scale(a: V, k: f64) -> V {
    a.map(|x| x * k)
}
pub(super) fn cross([x, y, z]: V, [u, v, w]: V) -> V {
    [y * w - z * v, z * u - x * w, x * v - y * u]
}
pub(super) fn lerp(a: V, b: V, t: f64) -> V {
    add(a, sub(b, a), t)
}
pub(super) fn local([x, y, z, w]: Q, v: V) -> V {
    rotate([-x, -y, -z, w], v)
}

pub(super) fn norm2(v: V) -> f64 {
    crate::dot(&v, &v)
}
pub(super) fn length(v: V) -> f64 {
    norm2(v).sqrt()
}
pub(super) fn normalized(v: V) -> V {
    let d = length(v);
    if d == 0. {
        v
    } else {
        scale(v, 1. / d)
    }
}

pub(super) fn multiply([x, y, z, w]: Q, [a, b, c, d]: Q) -> Q {
    [
        x * d + w * a + y * c - z * b,
        y * d + w * b + z * a - x * c,
        z * d + w * c + x * b - y * a,
        w * d - x * a - y * b - z * c,
    ]
}

// Clip a cyclic polygon against a half-space. Callers supply either a
// bounded stack buffer (box pairs) or reusable mesh scratch.
pub(super) fn clip(
    vertices: &[V],
    axis: V,
    limit: f64,
    tolerance: f64,
    mut push: impl FnMut(V) -> Option<()>,
) -> Option<()> {
    let Some(mut prev) = vertices.last().copied() else {
        return Some(());
    };

    let mut a = crate::dot(&prev, &axis) - limit;
    for &p in vertices {
        let b = crate::dot(&p, &axis) - limit;
        if (a > tolerance) != (b > tolerance) {
            push(lerp(prev, p, (a / (a - b)).clamp(0., 1.)))?
        }
        if b <= tolerance {
            push(p)?
        }
        prev = p;
        a = b;
    }
    Some(())
}

pub(super) fn cut(poly: &mut Vec<V>, scratch: &mut Vec<V>, n: V, h: f64, eps: f64) -> bool {
    scratch.clear();
    clip(poly, n, h, eps, |p| {
        scratch.push(p);
        Some(())
    })
    .expect("growable clip buffer");
    std::mem::swap(scratch, poly);
    !poly.is_empty()
}
// Greedy farthest-point sampling. With four supports, recomputing the
// minimum costs at most six distances per point and needs no scratch.
pub(super) fn spread(points: &[V], eps: f64, selected: &mut [V; 4]) -> usize {
    let Some(&first) = points.first() else {
        return 0;
    };
    selected[0] = first;
    let mut count = 1;
    while count < 4 {
        let mut best = eps * eps;
        let mut next = None;
        for &p in points {
            let distance = selected[..count]
                .iter()
                .map(|&q| norm2(sub(p, q)))
                .fold(f64::INFINITY, f64::min);
            if distance > best {
                best = distance;
                next = Some(p)
            }
        }
        let Some(p) = next else { break };
        selected[count] = p;
        count += 1;
    }
    count
}

#[inline(always)]
pub(super) fn dot(a: &[f64], b: &[f64]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
