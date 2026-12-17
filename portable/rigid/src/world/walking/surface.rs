//! Local, two-sided triangle surfaces for shape casts. Keep source IDs
//! through BVH reordering so replay traces can identify the landing region.
use super::super::{arc, mesh::Surface, Rigid, Shape};
use crate::{
    crossing::{mesh, poly::Solid},
    geometry::{dot, length, local, rotate, scale, V},
    walk::Hit,
};
use std::cell::Cell;
type Result<T> = std::result::Result<T, &'static str>;

/// Keep one candidate budget across the walk, support path and all obstacle sweeps.
#[derive(Clone, Copy)]
pub(super) struct Target<'a> {
    pub id: usize,
    pub initial: &'a Rigid,
    pub mesh: Option<&'a Surface>,
    pub budget: &'a Cell<usize>,
    pub after_drift: bool,
}

impl Target<'_> {
    // Indexed assets can be offset beyond their proxy by a shared reference frame.
    pub fn bound(&self) -> f64 {
        self.mesh.map_or(self.initial.bound, |mesh| mesh.bound)
    }
    pub fn cast(&self, probe: &Rigid, target: &Rigid, d: V) -> Result<Option<Hit>> {
        self.cast_below(probe, target, d, f64::INFINITY)
    }
    pub fn cast_below(
        &self,
        probe: &Rigid,
        target: &Rigid,
        d: V,
        ceiling: f64,
    ) -> Result<Option<Hit>> {
        let Some(mesh) = self.mesh else {
            return Ok(
                arc::cast(probe, target, d, self.after_drift)?.map(|(fraction, normal)| Hit {
                    fraction,
                    normal,
                    id: self.id,
                    triangle: None,
                }),
            );
        };
        let body = &probe.body;
        let bound = probe.bound;
        let id = self.id;
        let mut best: Option<Hit> = None;
        let distance = length(d);
        let local_d = local(body.orientation, d);
        let solid = Solid::new(body.half, body.shape == Shape::Cylinder);
        mesh.visit(probe, &target.body, d, self.budget, |face, points| {
            let contact = if body.shape == Shape::Sphere {
                mesh::sphere_cast(points, local_d, body.half.into_iter().fold(0., f64::max))?
            } else {
                poly_cast(&solid, points, local_d)?
            };
            let Some((fraction, n)) = contact else {
                return Ok(());
            };
            let normal = rotate(body.orientation, n);
            if dot(&normal, &d) >= -1e-7 * distance {
                return Ok(());
            }
            // A rider under a second deck must stay on the lower floor.
            // Reject overhead faces before comparing candidate distances.
            if ceiling.is_finite() && normal[2] > 0. {
                let center = body.position[2] + d[2] * fraction;
                if center - body.reach(normal) / normal[2] > ceiling {
                    return Ok(());
                }
            }
            if let Some(other) = best {
                let tied = other.fraction == fraction
                    || ((other.fraction - fraction).abs() * distance <= 1e-9 * bound
                        && dot(&other.normal, &normal) > 1. - 1e-9);
                let keep = if tied {
                    other.triangle.unwrap() < face
                } else {
                    other.fraction < fraction
                };
                if keep {
                    return Ok(());
                }
            }
            best = Some(Hit {
                fraction,
                normal,
                id,
                triangle: Some(face),
            });

            Ok(())
        })?;
        Ok(best)
    }
    pub fn penetration(&self, probe: &Rigid, target: &Rigid) -> Result<Option<(f64, V)>> {
        let Some(mesh) = self.mesh else {
            return arc::separation(probe, target).map(Some);
        };
        let body = &probe.body;
        let solid = Solid::new(body.half, body.shape == Shape::Cylinder);
        let mut deepest = None;
        mesh.visit(probe, &target.body, [0.; 3], self.budget, |_, points| {
            let (gap, n) = if body.shape == Shape::Sphere {
                mesh::sphere_gap(points, body.half.into_iter().fold(0., f64::max))
            } else {
                let (gap, n) = solid.gap(points);
                // Use the circular radius along a rotating wall normal.
                // The inscribed rim alone produces a periodic clearance error.
                let extra = if body.shape == Shape::Cylinder {
                    body.reach(rotate(body.orientation, n)) - solid.reach(n)
                } else {
                    0.
                };
                (gap - extra, n)
            };
            if gap < 0. && deepest.is_none_or(|(old, _)| gap < old) {
                deepest = Some((gap, rotate(body.orientation, n)));
            }
            Ok(())
        })?;
        Ok(deepest)
    }
}
// Clip the moving center to the intersection of all projected contact
// intervals. The last entering plane supplies the opposing normal.
fn poly_cast(solid: &Solid, points: [V; 3], d: V) -> Result<Option<(f64, V)>> {
    let mut enter = f64::NEG_INFINITY;
    let mut exit = 1_f64;
    let mut normal = [0.; 3];
    let mut gap = f64::NEG_INFINITY;
    let intersects = solid.axes(points, |n, lo, hi| {
        let speed = dot(&n, &d);
        gap = gap.max(lo.max(-hi));
        if speed.abs() < 1e-14 {
            return lo <= 0. && hi >= 0.;
        }
        let (a, b, sign) = if speed > 0. {
            (lo / speed, hi / speed, -1.)
        } else {
            (hi / speed, lo / speed, 1.)
        };
        if a > enter {
            enter = a;
            normal = scale(n, sign)
        }
        exit = exit.min(b);
        enter <= exit && exit >= 0.
    });
    if !intersects {
        return Ok(None);
    }
    if gap < -1e-9 {
        return Err("Walking collider overlaps mesh");
    }
    Ok((enter >= -1e-10).then_some((enter.max(0.), normal)))
}
