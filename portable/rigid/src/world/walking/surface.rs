//! Local, two-sided triangle surfaces for shape casts. Keep source IDs
//! through BVH reordering so replay traces can identify the landing region.
use super::super::{arc, Body, Rigid, Shape, World};
use crate::{
    crossing::{mesh, poly::Solid},
    geometry::{add, dot, length, local, rotate, scale, sub, V},
    triangle_tree::{self, Bounds, Face, Node},
    walk::Hit,
};
use std::cell::Cell;
type Result<T> = std::result::Result<T, &'static str>;

pub(in crate::world) struct Surface {
    bound: f64,
    xyz: Vec<f64>,
    faces: Vec<Face>,
    nodes: Vec<Node>,
}
impl World {
    pub fn walk_triangle_count(&self, id: usize) -> Option<usize> {
        self.walk_surfaces.get(&id).map(|s| s.faces.len())
    }
    /// Vertices use the render mesh's normalized local coordinates.
    pub fn set_walk_surface<T: Copy + Into<f64>>(
        &mut self,
        id: usize,
        vertices: &[[T; 3]],
        indices: &[u32],
    ) -> Result<()> {
        let body = self
            .body(id)
            .filter(|b| b.mass.is_none() && b.shape == Shape::Box && !self.spawns.contains_key(&id))
            .ok_or("Expected a solid mesh proxy")?;
        if self.fixed != self.bodies.len() {
            return Err("Dynamic mesh contacts require the SDK");
        }
        if indices.is_empty()
            || indices.len() % 3 != 0
            || indices.iter().any(|&i| i as usize >= vertices.len())
            || vertices.len() > 100000
            || indices.len() > 600000
        {
            return Err("Invalid walking mesh indices");
        }
        let total = self
            .walk_surfaces
            .iter()
            .filter(|(i, _)| **i != id)
            .map(|(_, s)| s.xyz.len() + 3 * s.faces.len())
            .sum::<usize>();
        if total + 3 * vertices.len() + indices.len() > 3_000_000 {
            return Err("Walking mesh budget exceeded");
        }
        let mut bound = 0_f64;
        let mut xyz = Vec::with_capacity(3 * vertices.len());
        for point in vertices {
            let p = std::array::from_fn(|i| point[i].into() * 2. * body.half[i]);
            let radius = length(p);
            if !radius.is_finite() {
                return Err("Invalid walking surface");
            }
            bound = bound.max(radius);
            xyz.extend(p);
        }
        let ids = indices.iter().copied().map(f64::from).collect::<Vec<_>>();
        let (mut faces, collapsed) = triangle_tree::surface(&xyz, &ids, false);
        if collapsed != 0 {
            return Err("Degenerate walking surface");
        }
        let mut nodes = vec![];
        triangle_tree::build(&mut nodes, &mut faces, 0);
        self.walk_surfaces.insert(
            id,
            Surface {
                bound,
                xyz,
                faces,
                nodes,
            },
        );
        Ok(())
    }
}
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
impl Surface {
    // Keep the tree in object coordinates and transform only candidate
    // triangles into the walker's frame, even for animated platforms.
    fn visit(
        &self,
        probe: &Rigid,
        target: &Body,
        d: V,
        budget: &Cell<usize>,
        mut test: impl FnMut(usize, [V; 3]) -> Result<()>,
    ) -> Result<()> {
        let body = &probe.body;
        let bound = probe.bound;
        let start = local(target.orientation, sub(body.position, target.position));
        let end = add(start, local(target.orientation, d), 1.);
        let query = Bounds {
            lo: std::array::from_fn(|k| start[k].min(end[k]) - bound),
            hi: std::array::from_fn(|k| start[k].max(end[k]) + bound),
        };
        let mut stack = vec![self.nodes.len() - 1];
        while let Some(index) = stack.pop() {
            let node = &self.nodes[index];
            if !node.bounds.overlaps(query) {
                continue;
            }
            if let Some(children) = node.children {
                stack.extend(children);
                continue;
            }
            for face in &self.faces[node.start..node.end] {
                if !face.bounds.overlaps(query) {
                    continue;
                }
                budget.set(
                    budget
                        .get()
                        .checked_sub(1)
                        .ok_or("Walking triangle budget exceeded")?,
                );
                let points = face
                    .points(&self.xyz)
                    .map(|v| local(body.orientation, rotate(target.orientation, sub(v, start))));
                test(face.id, points)?;
            }
        }
        Ok(())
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
