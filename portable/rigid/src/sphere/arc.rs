//! Finite rotating beams and ball sensors against moving primitive colliders.
//! Work in the target's translating frame, including offset compound children.
use super::{sweep::Rotation, Shape, Solid};
use crate::geometry::{
    add, dot, length, lerp, local, multiply, norm2, normalized, rotate, sub, vec3, Q, V,
};

const ID: Q = [0., 0., 0., 1.];
const ZERO: V = [0.; 3];
const BITS: u32 = 38;

fn angle(q: Q) -> f64 {
    2. * libm::atan2(length(vec3(&q)), q[3].abs())
}

struct Orbit {
    arm: V,
    turn: Rotation,
    chord: V,
    speed: f64,
    curvature: f64,
}
impl Orbit {
    fn new(arm: V, q: Q) -> Self {
        let chord = sub(rotate(q, arm), arm);
        let turn_angle = angle(q);
        let speed = turn_angle * length(arm);
        Self {
            arm,
            turn: Rotation::new(ID, q),
            chord,
            speed: speed + length(chord),
            curvature: turn_angle * speed,
        }
    }
    fn correction(&self, t: f64) -> V {
        if t == 0. || t == 1. || self.arm == ZERO {
            return ZERO;
        }
        add(
            sub(rotate(self.turn.at(t), self.arm), self.arm),
            self.chord,
            -t,
        )
    }
}

#[derive(Clone, Copy)]
struct Sample {
    start: V,
    end: V,
    rotation: Q,
    gap: f64,
    normal: V,
    along: f64,
}
impl Sample {
    fn separation(&self, n: V, shape: Shape, thickness: f64) -> f64 {
        let d = local(self.rotation, n);
        let support = match shape {
            Shape::Box(h) => dot(&d.map(f64::abs), &h),
            Shape::Cylinder(r, h) => r * libm::hypot(d[0], d[1]) + h * d[2].abs(),
            Shape::Sphere(r) => r,
        };
        dot(&self.start, &n).min(dot(&self.end, &n)) - support - thickness
    }
}

// Initial solid, next center and orientation, target arm, beam origin,
// translation, offset, direction, range, thickness, turn, source arm and
// source turn. A world-space beam on a moving child can have two distinct turns.
pub(crate) fn run(p: &mut [f64]) -> i32 {
    if p.len() != 54 || !p[..46].iter().all(|x| x.is_finite()) || p[33] < 0. || p[34] < 0. {
        return -1;
    }
    let Some(mut solid) = Solid::parse(p) else {
        return -1;
    };
    let half = vec3(&p[8..]);
    if matches!(solid.shape, Shape::Sphere(_)) {
        solid.shape = Shape::Sphere(half.into_iter().fold(0., f64::max))
    }
    let q = |i: usize| -> Q { p[i..i + 4].try_into().unwrap() };
    let (next, turn, source_turn) = (q(14), q(35), q(42));
    if [solid.rotation, next, turn, source_turn]
        .iter()
        .any(|v| (dot(v, v) + v[3] * v[3] - 1.).abs() > 1e-6)
    {
        return -1;
    }
    let [x, y, z, w] = solid.rotation;
    let delta = crate::motion::normalize(multiply(next, [-x, -y, -z, w]));
    let target = Orbit::new(vec3(&p[18..]), delta);
    let source = Orbit::new(vec3(&p[39..]), source_turn);
    let travel = sub(vec3(&p[11..]), solid.center);
    let relative = sub(vec3(&p[24..]), travel);
    let offset = vec3(&p[27..]);
    let base = sub(sub(vec3(&p[21..]), solid.center), offset);
    let reach = length(half);
    let thickness = p[34];
    let orbital = source.curvature + target.curvature;
    let max_center = length(base).max(length(add(base, relative, 1.))) + orbital / 8.;
    // Truncate the distant end before estimating how fast the tip travels.
    let range = p[33].min(max_center + length(offset) + reach + thickness);
    let arm = add(offset, vec3(&p[30..]), range);
    let radius = length(offset).max(length(arm));
    let a = angle(turn);
    let b = if matches!(solid.shape, Shape::Sphere(_)) {
        0.
    } else {
        angle(delta)
    };
    let speed = length(relative) + a * radius + b * reach + source.speed + target.speed;
    let curvature = a * a * radius + b * b * reach + orbital;
    let roundoff = 32. * f64::EPSILON * (max_center + radius + reach);
    let tol = 1e-10f64.max(4. * roundoff);
    if !speed.is_finite() || !curvature.is_finite() {
        return -1;
    }
    if speed == 0. {
        return 0;
    }
    let mount = Rotation::new(ID, turn);
    let orientation = Rotation::new(solid.rotation, next);
    let sample = |t: f64| {
        let pivot = sub(
            add(add(base, relative, t), source.correction(t), 1.),
            target.correction(t),
        );
        let rotation = mount.at(t);
        let start = add(pivot, rotate(rotation, offset), 1.);
        let end = add(pivot, rotate(rotation, arm), 1.);
        let pose = Solid {
            shape: solid.shape,
            center: ZERO,
            rotation: orientation.at(t),
        };
        let (hit, along, _) = pose.link(start, end, thickness, thickness, 52)?;
        let mut normal = hit.normal;
        if along > 0. && along < 1. {
            let axis = normalized(sub(end, start));
            let projected = add(normal, axis, -dot(&normal, &axis));
            if norm2(projected) > 0.99 {
                normal = normalized(projected)
            }
        }
        Some(Sample {
            start,
            end,
            rotation: pose.rotation,
            normal,
            along,
            gap: -hit.depth - tol,
        })
    };
    let clear = |a: Sample, b: Sample, width: f64| {
        // Chord error bounds each material point's departure from linear motion.
        let error = curvature * width * width / 8. + tol;
        [a.normal, b.normal].into_iter().any(|n| {
            a.separation(n, solid.shape, thickness) > error
                && b.separation(n, solid.shape, thickness) > error
        }) || a.gap + b.gap > speed * width + 2. * roundoff
    };
    let Some(start) = sample(0.) else { return -1 };
    if start.gap <= 0. {
        return 0;
    }
    let Some(end) = sample(1.) else { return -1 };
    let Ok((lower, hit)) = crate::entry::first(sample, clear, |s| s.gap, start, end, 48, BITS)
    else {
        return -1;
    };
    let Some((time, hit)) = hit else {
        return if lower.is_finite() { -2 } else { 0 };
    };
    if time - lower > crate::entry::precision(BITS) {
        return -2;
    }
    let center = add(add(solid.center, travel, time), target.correction(time), 1.);
    let point = add(
        add(lerp(hit.start, hit.end, hit.along), hit.normal, -thickness),
        center,
        1.,
    );
    p[46] = time;
    p[47] = range * hit.along;
    p[48..51].copy_from_slice(&point);
    p[51..].copy_from_slice(&hit.normal);
    1
}
