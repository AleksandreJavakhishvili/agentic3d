//! Earliest rotational crossing. Probe copies of the free trajectories so
//! the live world is advanced exactly once at the selected impact time.
use super::{Body, Rigid, Shape};
use crate::{
    boxes,
    crossing::{self, poly::pair},
    geometry::{cross, dot, length, local, norm2, rotate, scale, sub, vec3, V},
    motion, sphere,
};
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Copy, Default)]
pub(super) struct Bounds {
    pub speed: f64,
    angular: f64,
    curvature: f64,
}
impl Bounds {
    pub fn new(b: &Rigid, h: f64, fall: V, entry: bool) -> Self {
        let w = b.body.spin;
        let mut out = Self {
            curvature: 2. * length(fall),
            ..Self::default()
        };
        if b.radius > 0.
            || (b.moment == [0.; 3]
                && (w == [0.; 3]
                    || (b.body.shape == Shape::Cylinder
                        && norm2(cross(b.body.axis(), w)) <= 1e-26 * norm2(w))))
        {
            return out;
        }
        let mut s = [0.; 10];
        s[..4].copy_from_slice(&b.body.orientation);
        s[4..7].copy_from_slice(&w);
        s[7..10].copy_from_slice(&b.moment);
        let (speed, angular) = if b.inverse == 0. {
            let angle = length(w) * h;
            (angle, angle * angle)
        } else {
            motion::bounds::bounds(&b.props, &s, h)
        };
        out.speed = if entry && speed * b.bound < 1e-10 {
            0.
        } else {
            speed
        };
        out.angular = angular;
        out.curvature += angular * b.bound;
        out
    }
}
impl Body {
    fn axis(&self) -> V {
        rotate(self.orientation, [0., 0., 1.])
    }
    pub(super) fn reach(&self, n: V) -> f64 {
        let [x, y, z] = self.half;
        let [i, j, k] = local(self.orientation, n).map(f64::abs);
        match self.shape {
            Shape::Sphere => x.max(y).max(z),
            Shape::Box => i * x + j * y + k * z,
            Shape::Cylinder => i.hypot(j) * x.max(y) + k * z,
        }
    }
    fn turn(&self, other: &Body, bound: f64) -> f64 {
        if self.shape == Shape::Sphere {
            return 0.;
        }
        let q = self.orientation;
        let r = other.orientation;
        let sign = if dot(&q, &r) + q[3] * r[3] < 0. {
            -1.
        } else {
            1.
        };
        2. * bound
            * q.into_iter()
                .zip(r)
                .fold(0_f64, |d, (a, b)| d.hypot(a - sign * b))
    }
}
struct Sample {
    t: f64,
    a: Body,
    b: Body,
    n: V,
    gap: f64,
    rims: Option<V>,
}
fn cylinders(a: &Body, b: &Body, mode: f64, v: V) -> [f64; 30] {
    let mut p = [0.; 30];
    p[0] = mode;
    p[1..4].copy_from_slice(&v);
    for (at, body) in [(4, a), (9, b)] {
        p[at..at + 3].copy_from_slice(&body.axis());
        p[at + 3] = body.half[0].max(body.half[1]);
        p[at + 4] = body.half[2];
    }
    pair::run(&mut p);
    p
}
impl Sample {
    fn separation(&self, n: V, round: bool) -> f64 {
        let d = dot(&sub(self.a.position, self.b.position), &n);
        if !round && self.rims.is_some() {
            d - cylinders(&self.a, &self.b, 2., n)[17]
        } else {
            d - self.a.reach(n) - self.b.reach(n)
        }
    }
}
struct Search<'a> {
    sweep: Option<[&'a Body; 2]>,
    a: &'a Rigid,
    b: &'a Rigid,
    h: f64,
    margin: f64,
    curve: f64,
    speed: f64,
    angular: f64,
}
impl Search<'_> {
    fn sample(&self, t: f64) -> Result<Sample> {
        let at = |body: &Rigid| {
            let mut probe = body.clone();
            if t > 0. {
                probe.advance(t * self.h)
            }
            probe.body
        };
        let (a, b) = match self.sweep {
            Some([a, b]) => (between(a, &self.a.body, t), between(b, &self.b.body, t)),
            None => (at(self.a), at(self.b)),
        };
        let delta = sub(a.position, b.position);
        let mut rims = None;
        let (gap, n) = if a.shape == Shape::Sphere {
            let mut p = [0.; 27];
            p[0] = b.shape as u8 as f64;
            b.pose(&mut p[1..]);
            p[11] = -1.;
            p[12] = f64::INFINITY;
            p[13..16].copy_from_slice(&a.position);
            p[16] = self.a.radius;
            if sphere::run(&mut p) != 1 {
                return Err("Invalid sphere arc");
            }
            (-p[24], vec3(&p[21..]))
        } else if a.shape == Shape::Cylinder {
            let p = cylinders(&a, &b, 1., delta);
            rims = Some(vec3(&p[18..]));
            (p[17], vec3(&p[14..]))
        } else if b.shape == Shape::Cylinder {
            let mut p = [0.; 24];
            p[0] = 12.;
            p[1..4].copy_from_slice(&local(b.orientation, delta));
            p[10] = b.half[0].max(b.half[1]);
            p[11] = b.half[2];
            for i in 0..3 {
                let mut axis = [0.; 3];
                axis[i] = 1.;
                let edge = scale(local(b.orientation, rotate(a.orientation, axis)), a.half[i]);
                p[12 + 3 * i..15 + 3 * i].copy_from_slice(&edge);
            }
            if crossing::run(&mut p) != 1 {
                return Err("Invalid box-cylinder arc");
            }
            (p[23], rotate(b.orientation, vec3(&p[4..])))
        } else {
            let mut p = [0.; 82];
            p[0] = 2.;
            a.pose(&mut p[2..]);
            b.pose(&mut p[12..]);
            if boxes::run(&mut p) < 0 {
                return Err("Invalid box arc");
            }
            (p[25], vec3(&p[22..]))
        };
        if !gap.is_finite() {
            return Err("Nonfinite rotational gap");
        }
        Ok(Sample {
            a,
            b,
            t,
            n,
            gap,
            rims,
        })
    }
    fn first(&self, l: &Sample, r: &Sample, depth: u8, budget: &mut usize) -> Result<Option<f64>> {
        let w = r.t - l.t;
        // A material point deviates from its chord by at most M w² / 8.
        // A fixed separating plane at both ends can therefore reject a span.
        let mut error = self.curve * w * w / 8. + 1e-13;
        if let (Some(x), Some(y)) = (l.rims, r.rims) {
            let outer = error + 2. * pair::PARALLEL * self.a.bound;
            for n in [l.n, r.n] {
                if l.separation(n, true) > outer && r.separation(n, true) > outer {
                    return Ok(None);
                }
            }
            error += pair::rim_error(&[
                x[0],
                x[1],
                x[2],
                y[0],
                y[1],
                y[2],
                w,
                self.speed,
                self.angular,
                self.a.bound + self.b.bound,
            ]);
        }
        if (l.gap > error && r.separation(l.n, false) > error)
            || (r.gap > error && l.separation(r.n, false) > error)
        {
            return Ok(None);
        }
        let gap = l.gap.min(r.gap);
        if l.rims.is_none() && gap > error {
            // Interpolating the normal adds a bilinear chord error.
            let travel = length(sub(
                sub(l.a.position, l.b.position),
                sub(r.a.position, r.b.position),
            )) + l.a.turn(&r.a, self.a.bound)
                + l.b.turn(&r.b, self.b.bound);
            if gap > error + length(sub(l.n, r.n)) * travel / 4. {
                return Ok(None);
            }
        }
        if depth == 48 {
            return Ok((r.gap <= self.margin / 2.).then_some(r.t));
        }
        *budget = budget
            .checked_sub(1)
            .ok_or("Rotational crossing did not converge. Reduce dt or increase substeps.")?;
        let m = self.sample((l.t + r.t) / 2.)?;
        if self.sweep.is_some() && m.gap <= 0. {
            return Ok(Some(m.t));
        }
        if m.gap > 0. && l.separation(m.n, false).min(r.separation(m.n, false)) > error {
            return Ok(None);
        }
        if let Some(t) = self.first(l, &m, depth + 1, budget)? {
            return Ok(Some(t));
        }
        self.first(&m, r, depth + 1, budget)
    }
}
fn swap(a: &Rigid, b: &Rigid) -> bool {
    b.radius > 0. || (a.body.shape == Shape::Cylinder && b.body.shape != Shape::Cylinder)
}

// Shortest-arc orientation and linear relative translation between accepted
// solver samples. A sphere's orientation has no effect on overlap.
fn angle(a: &Body, b: &Body) -> f64 {
    if a.shape == Shape::Sphere || a.orientation == b.orientation {
        return 0.;
    }
    a.orientation
        .iter()
        .zip(b.orientation)
        .map(|(x, y)| x * y)
        .sum::<f64>()
        .abs()
        .min(1.)
        .acos()
}
fn between(a: &Body, b: &Body, t: f64) -> Body {
    if t == 0. {
        return *a;
    }
    if t == 1. {
        return *b;
    }
    let mut body = *a;
    body.position = crate::geometry::lerp(a.position, b.position, t);
    let h = angle(a, b);
    if h > 0. {
        let sign = if a
            .orientation
            .iter()
            .zip(b.orientation)
            .map(|(x, y)| x * y)
            .sum::<f64>()
            < 0.
        {
            -1.
        } else {
            1.
        };
        let (l, r) = (
            ((1. - t) * h).sin() / h.sin(),
            sign * (t * h).sin() / h.sin(),
        );
        body.orientation = std::array::from_fn(|i| l * a.orientation[i] + r * b.orientation[i]);
    }
    body
}

// Return endpoint overlap and whether a complete transit occurred. The same
// directional gap tests and adaptive interval rejection power collision CCD.
pub(super) fn overlap(
    a: &Rigid,
    b: &Rigid,
    p: &Body,
    q: &Body,
    check_transit: bool,
) -> Result<(bool, bool)> {
    let (a, b, p, q) = if swap(a, b) {
        (b, a, q, p)
    } else {
        (a, b, p, q)
    };
    let x = sub(p.position, q.position);
    let y = sub(a.body.position, b.body.position);
    let r = a.bound + b.bound + 1e-10;
    if (0..3).any(|i| x[i].min(y[i]) > r || x[i].max(y[i]) < -r) {
        return Ok((false, false));
    }
    let u = 2. * angle(p, &a.body);
    let v = 2. * angle(q, &b.body);
    let search = Search {
        a,
        b,
        h: 1.,
        sweep: Some([p, q]),
        margin: 2e-10,
        curve: u * u * a.bound + v * v * b.bound,
        speed: u + v,
        angular: 0.,
    };
    let end = search.sample(1.)?;
    if end.gap <= 1e-10 {
        return Ok((true, false));
    }
    if !check_transit {
        return Ok((false, false));
    }
    let start = search.sample(0.)?;
    Ok((
        false,
        start.gap <= 1e-10 || search.first(&start, &end, 0, &mut 4096)?.is_some(),
    ))
}

pub(super) fn entry(
    a: &Rigid,
    b: &Rigid,
    x: Bounds,
    y: Bounds,
    h: f64,
    entry: bool,
) -> Result<Option<f64>> {
    let (a, b) = if swap(a, b) { (b, a) } else { (a, b) };
    let margin = match (a.body.shape, b.body.shape) {
        (Shape::Sphere, _) => 1e-8,
        (Shape::Box, Shape::Cylinder) => {
            1e-10
                * a.body
                    .half
                    .into_iter()
                    .chain(b.body.half)
                    .fold(0., f64::max)
        }
        _ => 2e-8,
    };
    let search = Search {
        sweep: None,
        a,
        b,
        h,
        margin,
        curve: x.curvature + y.curvature,
        speed: x.speed + y.speed,
        angular: x.angular + y.angular,
    };
    let mut start = search.sample(0.)?;
    if start.gap <= margin {
        if !entry || start.gap < -margin {
            return Ok(None);
        }
        // Probe departures before looking for re-entry. A short enough
        // excursion between probes can still escape detection.
        for i in (1..=20).rev() {
            start = search.sample(2_f64.powi(-i))?;
            if start.gap > margin {
                break;
            }
            if start.gap < -margin {
                return Ok(None);
            }
        }
        if start.gap <= margin {
            return Ok(None);
        }
    }
    let end = search.sample(1.)?;
    if !entry && end.gap <= margin {
        return Ok(None);
    }
    search.first(&start, &end, 0, &mut 4096)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{geometry::xyz_rotation, world::World};
    #[test]
    fn hidden_corner_impact_after_a_page_of_near_misses() {
        let dt = 1. / 120.;
        let fixed = Body {
            shape: Shape::Box,
            position: [2.7, 0., 0.],
            half: [1.; 3],
            orientation: [0., 0., 0., 1.],
            spin: [0.; 3],
            velocity: [0.; 3],
            mass: None,
            ccd: false,
            friction: 0.,
            restitution: 1.,
        };
        // For 32 candidates per page the only hit is on page two.
        let mut bodies = vec![fixed; 32];
        let theta = 44.5_f64.to_radians();
        bodies.push(Body {
            position: [1. + theta.sin() + theta.cos(), 0., 0.],
            ..fixed
        });
        bodies.push(Body {
            mass: Some(1.),
            ccd: true,
            position: [0.; 3],
            orientation: xyz_rotation([0., 44., 0.]),
            spin: [0., 2_f64.to_radians() / dt, 0.],
            ..fixed
        });
        let mut world = World::new(bodies, [0.; 3]).unwrap();
        let mut times = Vec::new();
        world
            .step_observed(dt, |_, t| {
                times.push(t);
                Ok(())
            })
            .unwrap();
        // x = sin(theta) + cos(theta) reaches the wall at 44.5 degrees
        // and drops below it again at 45.5 degrees without a collision.
        assert_eq!(world.stats.box_splits, 1);
        assert_eq!(times.len(), 2);
        assert!((times[0] - 0.25).abs() < 1e-7, "{times:?}");
        assert_eq!(world.contacts().collect::<Vec<_>>(), [(33, 32)]);
    }
}

pub(super) fn separation(probe: &Rigid, target: &Rigid) -> Result<(f64, V)> {
    let flipped = swap(probe, target);
    let (a, b) = if flipped {
        (target, probe)
    } else {
        (probe, target)
    };
    let s = Search {
        a,
        b,
        h: 0.,
        sweep: None,
        margin: 0.,
        curve: 0.,
        speed: 0.,
        angular: 0.,
    }
    .sample(0.)?;
    let n = if flipped { scale(s.n, -1.) } else { s.n };
    Ok((s.gap, n))
}

// With fixed orientations, a separating plane can close no faster than
// the relative translation projected onto its normal. Advance to the plane,
// then recompute the closest separating feature for curved shapes.
pub(super) fn cast(
    rider: &Rigid,
    target: &Rigid,
    d: V,
    after_drift: bool,
) -> Result<Option<(f64, V)>> {
    let mut probe = rider.clone();
    let mut t = 0.;
    let distance = length(d);
    for _ in 0..64 {
        probe.body.position = crate::geometry::add(rider.body.position, d, t);
        let (gap, n) = separation(&probe, target)?;
        if t == 0. && gap < -1e-9 {
            // An incoming rigid body can temporarily overlap the actor
            // before the next projection. Leave resolution to the solver.
            if after_drift {
                return Ok(Some((0., n)));
            }
            return Err("Walking collider overlaps obstacle");
        }
        let closing = -dot(&d, &n);
        if closing <= 1e-7 * distance {
            return Ok(None);
        }
        if gap <= 1e-10 {
            return Ok(Some((t, n)));
        }
        t += gap / closing;
        if t > 1. {
            return Ok(None);
        }
    }
    Err("Walking cast did not converge")
}
