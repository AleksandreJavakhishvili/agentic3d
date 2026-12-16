//! Fixed, two-sided triangle surfaces for shape casts. Keep source IDs
//! through BVH reordering so replay traces can identify the landing region.
use super::super::{Body, Shape, World};
use crate::{
    crossing::{mesh, poly::Solid},
    geometry::{add, dot, length, local, rotate, scale, sub, V},
    triangle_tree::{self, Bounds, Face, Node},
    walk::Hit,
};
type Result<T> = std::result::Result<T, &'static str>;

pub(in crate::world) struct Surface {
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
            .ok_or("Expected a fixed mesh proxy")?;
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
        let mut xyz = Vec::with_capacity(3 * vertices.len());
        for point in vertices {
            let p = std::array::from_fn(|i| point[i].into() * 2. * body.half[i]);
            let world = add(body.position, rotate(body.orientation, p), 1.);
            if !length(world).is_finite() {
                return Err("Invalid walking surface");
            }
            xyz.extend(world);
        }
        let ids = indices.iter().copied().map(f64::from).collect::<Vec<_>>();
        let (mut faces, collapsed) = triangle_tree::surface(&xyz, &ids, false);
        if collapsed != 0 {
            return Err("Degenerate walking surface");
        }
        let mut nodes = vec![];
        triangle_tree::build(&mut nodes, &mut faces, 0);
        self.walk_surfaces.insert(id, Surface { xyz, faces, nodes });
        Ok(())
    }
}
impl Surface {
    pub(super) fn cast(
        &self,
        id: usize,
        body: &Body,
        bound: f64,
        d: V,
        budget: &mut usize,
    ) -> Result<Option<Hit>> {
        let start = body.position;
        let end = add(start, d, 1.);
        let query = Bounds {
            lo: std::array::from_fn(|k| start[k].min(end[k]) - bound),
            hi: std::array::from_fn(|k| start[k].max(end[k]) + bound),
        };
        let mut best: Option<Hit> = None;
        let mut stack = vec![self.nodes.len() - 1];
        let distance = length(d);
        let local_d = local(body.orientation, d);
        let solid = Solid::new(body.half, body.shape == Shape::Cylinder);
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
                *budget = budget
                    .checked_sub(1)
                    .ok_or("Walking triangle budget exceeded")?;
                let points = face
                    .points(&self.xyz)
                    .map(|v| local(body.orientation, sub(v, start)));
                let contact = if body.shape == Shape::Sphere {
                    mesh::sphere_cast(points, local_d, body.half.into_iter().fold(0., f64::max))?
                } else {
                    poly_cast(&solid, points, local_d)?
                };
                let Some((fraction, n)) = contact else {
                    continue;
                };
                let normal = rotate(body.orientation, n);
                if dot(&normal, &d) >= -1e-7 * distance {
                    continue;
                }
                if let Some(other) = best {
                    let tied = other.fraction == fraction
                        || ((other.fraction - fraction).abs() * distance <= 1e-9 * bound
                            && dot(&other.normal, &normal) > 1. - 1e-9);
                    let keep = if tied {
                        other.triangle.unwrap() < face.id
                    } else {
                        other.fraction < fraction
                    };
                    if keep {
                        continue;
                    }
                }
                best = Some(Hit {
                    fraction,
                    normal,
                    id,
                    triangle: Some(face.id),
                });
            }
        }
        Ok(best)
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
