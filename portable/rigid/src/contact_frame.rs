//! Prepare the normal and friction axes for one manifold. Endpoints use
//! motion inertia properties, inverse mass, orientation, center, radius,
//! linear velocity and spin. Explicit-arm mode uses the center slots as arms.
use crate::geometry::{cross, dot, normalized, quat, scale, sub, vec3, V};
use crate::motion::{torque, PROPS};

const BODY: usize = PROPS + 15;
const HEADER: usize = 4 + 2 * BODY;
const AXIS: usize = 16;
const RECORD: usize = 3 * AXIS + 2;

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
