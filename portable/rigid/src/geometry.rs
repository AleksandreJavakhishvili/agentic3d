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
// Column-major matrix times a column vector.
pub(super) fn mat_vec(m: &[f64], v: V) -> V {
    std::array::from_fn(|i| m[i] * v[0] + m[i + 3] * v[1] + m[i + 6] * v[2])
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

pub(super) fn quat(v: &[f64]) -> Q {
    [v[0], v[1], v[2], v[3]]
}

pub(super) fn short_arc_spin(q: Q, target: Q, dt: f64) -> (f64, V) {
    let [x, y, z, w] = q;
    let delta = multiply(target, [-x, -y, -z, w]);
    let axis = vec3(&delta);
    let length = length(axis);
    let angle = 2. * libm::atan2(length, delta[3].abs());
    let speed = if delta[3] < 0. {
        -angle / dt
    } else {
        angle / dt
    };
    let spin = if length == 0. {
        [0.; 3]
    } else {
        axis.map(|x| x * (1. / length) * speed)
    };
    (angle, spin)
}

pub(super) fn unit(q: Q) -> Q {
    let d = q.iter().map(|x| x * x).sum::<f64>().sqrt();
    q.map(|x| x / d)
}
pub(super) fn arc(a: V, b: V) -> Q {
    let [x, y, z] = cross(a, b);
    let w = 1. + crate::dot(&a, &b);
    if w < 1e-14 {
        let [x, y, z] = normalized(cross(
            a,
            if a[0].abs() < 0.9 {
                [1., 0., 0.]
            } else {
                [0., 1., 0.]
            },
        ));
        return [x, y, z, 0.];
    }
    unit([x, y, z, w])
}

// Compose intrinsic XYZ rotations in degrees, as for authored part poses.
pub(super) fn xyz_rotation(degrees: V) -> Q {
    let [(sx, cx), (sy, cy), (sz, cz)] = degrees.map(|v| libm::sincos(v.to_radians() * 0.5));
    multiply(
        multiply([sx, 0., 0., cx], [0., sy, 0., cy]),
        [0., 0., sz, cz],
    )
}

// The rows of the inverse rotation are the unit columns of the part matrix.
// Choose the largest component to remain well-conditioned near a half turn.
pub(super) fn inverse_frame(m: [V; 3]) -> Q {
    let d = [m[0][0], m[1][1], m[2][2]];
    let trace = d[0] + d[1] + d[2];
    if trace > 0. {
        return unit([
            m[2][1] - m[1][2],
            m[0][2] - m[2][0],
            m[1][0] - m[0][1],
            1. + trace,
        ]);
    }
    let i = (0..3).max_by(|&i, &j| d[i].total_cmp(&d[j])).unwrap();
    let j = (i + 1) % 3;
    let k = (i + 2) % 3;
    let mut q = [0.; 4];
    q[i] = 1. + d[i] - d[j] - d[k];
    q[j] = m[i][j] + m[j][i];
    q[k] = m[i][k] + m[k][i];
    q[3] = m[k][j] - m[j][k];
    unit(q)
}

pub(super) fn frame_axes(m: &[f64], right_handed: bool) -> Option<[V; 3]> {
    let mut axes = [[0.; 3]; 3];
    for i in 0..3 {
        let axis = vec3(&m[4 * i..]);
        let scale = length(axis);
        if scale == 0. || !scale.is_finite() {
            return None;
        }
        axes[i] = axis.map(|v| v / scale);
        if axes[..i]
            .iter()
            .any(|a| crate::dot(a, &axes[i]).abs() > 1e-6)
        {
            return None;
        }
    }
    if right_handed && crate::dot(&axes[2], &cross(axes[0], axes[1])) <= 0. {
        return None;
    }
    Some(axes)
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
