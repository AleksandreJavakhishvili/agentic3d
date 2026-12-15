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
