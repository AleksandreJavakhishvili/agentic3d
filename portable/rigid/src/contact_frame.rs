//! Prepare the normal and friction axes for one manifold. Endpoints use
//! motion inertia properties, inverse mass, orientation, center, radius,
//! linear velocity and spin. Explicit-arm mode uses the center slots as arms.
use crate::geometry::{cross, dot, normalized, quat, scale, sub, vec3, V};
use crate::motion::{torque, PROPS};

pub(super) const BODY: usize = PROPS + 15;
pub(super) const HEADER: usize = 4 + 2 * BODY;
pub(super) const AXIS: usize = 16;
pub(super) const RECORD: usize = 3 * AXIS + 2;

fn arm(body: &[f64], point: V, normal: V, sign: f64) -> V {
    if body[30] == 0. {
        sub(point, vec3(&body[27..]))
    } else {
        scale(normal, sign * body[30])
    }
}

fn response(body: &[f64], moment: V) -> V {
    if body[22] == 0. {
        [0.; 3]
    } else {
        torque(body, quat(&body[23..]), moment)
    }
}

fn axis(out: &mut [f64], a: &[f64], b: &[f64], ra: V, rb: V, direction: V) {
    let ca = cross(ra, direction);
    let cb = cross(rb, direction);
    let sa = response(a, ca);
    let sb = response(b, cb);
    for (dst, v) in out.chunks_exact_mut(3).zip([direction, ca, cb, sa, sb]) {
        dst.copy_from_slice(&v);
    }
    out[15] = 1. / (a[22] + b[22] + dot(&ca, &sa) + dot(&cb, &sb));
}

pub(crate) fn run(p: &mut [f64]) -> i32 {
    if p.len() < HEADER {
        return -1;
    }
    let (head, data) = p.split_at_mut(HEADER);
    let (a, b) = head[4..].split_at(BODY);
    let n = vec3(&head[1..]);
    if !head.iter().all(|x| x.is_finite())
        || n == [0.; 3]
        || [a, b].iter().any(|body| {
            !matches!(body[0], 0. | 1. | 2. | 3.)
                || body[22] < 0.
                || body[30] < 0.
                || quat(&body[23..]) == [0.; 4]
        })
    {
        return -1;
    }
    if head[0] == 1. && data.len() == AXIS {
        axis(data, a, b, vec3(&a[27..]), vec3(&b[27..]), n);
    } else {
        if head[0] != 0. || data.is_empty() || data.len() % (3 + RECORD) != 0 {
            return -1;
        }
        let (points, rows) = data.split_at_mut(data.len() / (3 + RECORD) * 3);
        let t = normalized(cross(
            if n[0].abs() < 0.8 {
                [1., 0., 0.]
            } else {
                [0., 1., 0.]
            },
            n,
        ));
        let u = cross(n, t);
        for (point, row) in points.chunks_exact(3).zip(rows.chunks_exact_mut(RECORD)) {
            let ra = arm(a, vec3(point), n, -1.);
            let rb = arm(b, vec3(point), n, 1.);
            for (dst, dir) in row.chunks_exact_mut(AXIS).zip([n, t, u]) {
                axis(dst, a, b, ra, rb, dir);
            }
            // Isotropic inverse trace keeps the Coulomb disk independent
            // of the orientation of its tangent frame.
            let (x, y) = (row[31], row[47]);
            row[48] = if x == y { x } else { 2. / (1. / x + 1. / y) };
            row[49] = dot(&a[31..], &n) - dot(&b[31..], &n) + dot(&a[34..], &row[3..])
                - dot(&b[34..], &row[6..]);
        }
    }
    if data.iter().all(|x| x.is_finite()) {
        0
    } else {
        -1
    }
}

// One world keeps its immutable restitution table before the v1 frame.
// Reserve capacity for larger manifolds, but inspect only active points.
// Header: material words, points, two law codes, dt, cutoff, overlap,
// sustained enabled, travels, accelerations, rolling candidate, support
// orientation. Outputs: support plane, rolling eligibility.
pub(super) const POLICY: usize = 27;

pub(crate) fn run_v2(packet: &mut [f64]) -> i32 {
    use crate::{geometry::local, packet_index};
    let Some((s, rest)) = packet.split_first_chunk_mut::<POLICY>() else {
        return -1;
    };
    let Some(words) = packet_index(s[0], rest.len()) else {
        return -1;
    };
    let (materials, buffer) = rest.split_at_mut(words);
    let Some(cap) = buffer.len().checked_sub(HEADER) else {
        return -1;
    };
    let Some(count) = packet_index(s[1], cap / (3 + RECORD + 2)) else {
        return -1;
    };
    if count == 0
        || !s[..25].iter().all(|x| x.is_finite())
        || s[4] <= 0.
        || s[5] < 0.
        || !matches!(s[7], 0. | 1.)
        || !matches!(s[20], 0. | 1. | 2.)
        || (s[20] == 1. && quat(&s[21..]) == [0.; 4])
        || buffer[0] != 0.
    {
        return -1;
    }
    let (frame, results) = buffer.split_at_mut(HEADER + count * (3 + RECORD));
    if run(frame) != 0 {
        return -1;
    }
    let n = vec3(&frame[1..]);
    let (a, b) = frame[4..HEADER].split_at(BODY);
    let travel = dot(&s[8..], &n);
    let approach = dot(&s[11..], &n) - travel;
    let kick = s[4] * (dot(&s[14..], &n) - dot(&s[17..], &n));
    let supported = s[7] == 1. && s[6] - approach >= -1e-7;
    s[25] = s[6] + (dot(&a[27..], &n) - dot(&b[27..], &n));
    if ![travel, approach, kick, s[25]]
        .iter()
        .all(|x| x.is_finite())
    {
        return -1;
    }
    // A sphere at a box edge has no single supporting plane. A cylinder
    // needs two rim contacts to balance the friction load.
    let steady = (s[6] + travel).abs() < 1e-7
        && dot(&a[31..], &n).abs() <= s[5]
        && match s[20] {
            1. => local(quat(&s[21..]), n)
                .iter()
                .any(|x| x.abs() > 1. - 1e-12),
            2. => count == 2,
            _ => false,
        };
    s[26] = steady as u8 as f64;
    for (row, out) in frame[HEADER + 3 * count..]
        .chunks_exact(RECORD)
        .zip(results.chunks_exact_mut(2))
    {
        let Ok(target) = crate::contacts::velocity_target(s[2], s[3], materials, row[49], s[5])
        else {
            return -1;
        };
        out[0] = target;
        out[1] = (supported && target == 0. && (row[49] - kick).abs() <= 1e-8) as u8 as f64;
    }
    0
}
