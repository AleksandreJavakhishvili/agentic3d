//! Primitive contacts against two-sided, fixed or prescribed triangle surfaces.
//! The tree stays in mesh space. Candidate faces arrive in primitive space.
use super::{Body, Rigid, Shape, World};
use crate::{
    crossing::{
        mesh::{self, patch::Patch},
        poly::{self, Solid},
        Path,
    },
    geometry::{add, length, local, rotate, scale, sub, V},
    triangle_tree::{self, Bounds, Face, Node},
};
use std::cell::Cell;
type Result<T> = std::result::Result<T, &'static str>;
const EPS: f64 = 1e-8;

pub(super) struct Surface {
    pub(super) bound: f64,
    xyz: Vec<f64>,
    faces: Vec<Face>,
    nodes: Vec<Node>,
}
impl World {
    pub fn walk_triangle_count(&self, id: usize) -> Option<usize> {
        self.surfaces.get(&id).map(|s| s.faces.len())
    }
    pub fn set_walk_surface<T: Copy + Into<f64>>(
        &mut self,
        id: usize,
        vertices: &[[T; 3]],
        indices: &[u32],
    ) -> Result<()> {
        self.set_contact_surface(id, vertices, indices)
    }
    /// Vertices use the render mesh's normalized local coordinates.
    pub fn set_contact_surface<T: Copy + Into<f64>>(
        &mut self,
        id: usize,
        vertices: &[[T; 3]],
        indices: &[u32],
    ) -> Result<()> {
        let body = self
            .body(id)
            .filter(|b| {
                b.mass.is_none()
                    && b.shape == Shape::Box
                    && !self.spawns.contains_key(&id)
                    && !self.bodies[id].sensor
            })
            .ok_or("Expected a solid mesh proxy")?;
        if indices.is_empty()
            || indices.len() % 3 != 0
            || indices.iter().any(|&i| i as usize >= vertices.len())
            || vertices.len() > 100000
            || indices.len() > 600000
        {
            return Err("Invalid contact mesh indices");
        }
        let total = self
            .surfaces
            .iter()
            .filter(|(i, _)| **i != id)
            .map(|(_, s)| s.xyz.len() + 3 * s.faces.len())
            .sum::<usize>();
        if total + 3 * vertices.len() + indices.len() > 3_000_000 {
            return Err("Contact mesh budget exceeded");
        }
        let mut bound = 0_f64;
        let mut xyz = Vec::with_capacity(3 * vertices.len());
        for point in vertices {
            let p = std::array::from_fn(|i| point[i].into() * 2. * body.half[i]);
            let radius = length(p);
            if !radius.is_finite() {
                return Err("Invalid contact surface");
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
        self.surfaces.insert(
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
impl Surface {
    // Keep the tree in object coordinates and transform only candidate
    // triangles into the primitive frame, even for animated platforms.
    pub(super) fn visit(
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
                        .ok_or("Triangle contact budget exceeded")?,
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

impl Surface {
    pub(super) fn manifold(&self, a: &Rigid, b: &Rigid, event: &mut [f64]) -> Result<usize> {
        let body = &a.body;
        let mut patch = Patch::default();
        let solid = Solid::new(body.half, body.shape == Shape::Cylinder);
        let mut closest = None;
        let mut query = a.clone();
        query.bound += EPS;
        self.visit(
            &query,
            &b.body,
            [0.; 3],
            &Cell::new(200_000),
            |_, points| {
                if a.radius > 0. {
                    let (gap, n) = mesh::sphere_gap(points, a.radius);
                    if gap <= EPS && closest.is_none_or(|(g, _)| gap < g) {
                        closest = Some((gap, rotate(body.orientation, n)));
                    }
                } else {
                    patch.include(&solid, points, body.orientation, body.position);
                }
                Ok(())
            },
        )?;
        if let Some((gap, n)) = closest {
            if length(n) < 0.5 {
                return Err("Sphere center lies on triangle surface");
            }
            event[4..7].copy_from_slice(&n);
            event[7] = (-gap).max(0.);
            event[8..11].copy_from_slice(&add(body.position, n, -a.radius));
            return Ok(1);
        }
        let Some((n, depth)) = patch.contact() else {
            return Ok(0);
        };
        event[4..7].copy_from_slice(&n);
        event[7] = depth.max(0.);
        let mut points = [[0.; 3]; 4];
        let count = patch.select(&mut points);
        for (out, point) in event[8..].chunks_exact_mut(3).zip(&points[..count]) {
            out.copy_from_slice(point);
        }
        Ok(count)
    }

    pub(super) fn entry(&self, a: &Rigid, b: &Rigid, h: f64, angle: f64) -> Result<Option<f64>> {
        let v = scale(sub(a.body.velocity, b.body.velocity), h);
        let fall = scale(a.acceleration, 0.5 * h * h);
        let q = a.body.orientation;
        let path = Path {
            p: [0.; 3],
            v: local(q, v),
            a: local(q, fall),
        };
        let solid = Solid::new(a.body.half, a.body.shape == Shape::Cylinder);
        let turn = h * length(b.body.spin);
        let mut query = a.clone();
        // Expand the linear query by the possible quadratic deviation
        // and the chord swept by the most distant mesh vertex.
        query.bound += EPS + length(fall) + self.bound * turn.min(2.);
        let mut first = 1.;
        let mut start = None;
        let budget = Cell::new(200_000);
        self.visit(&query, &b.body, v, &budget, |_, points| {
            let gap = |p| {
                if a.radius > 0. {
                    mesh::sphere_gap(p, a.radius)
                } else {
                    solid.gap(p)
                }
            };
            let (distance, n) = gap(points);
            if distance <= EPS {
                if start.is_none_or(|(old, _)| distance < old) {
                    start = Some((distance, n));
                }
                return Ok(());
            }
            if angle + turn > 0. {
                // Bound each shape's closing speed, including rotation.
                // Sampling copies keeps the live state at the interval start.
                let vertices = points.map(|p| {
                    local(
                        b.body.orientation,
                        add(sub(a.body.position, b.body.position), rotate(q, p), 1.),
                    )
                });
                let radius = vertices.iter().copied().map(length).fold(0., f64::max);
                let speed = length(v) + 2. * length(fall) + angle * a.bound + turn * radius;
                let mut t = 0.;
                let mut clearance = distance;
                while clearance > EPS * 0.01 {
                    t += clearance / speed;
                    if t >= first {
                        return Ok(());
                    }
                    budget.set(
                        budget
                            .get()
                            .checked_sub(1)
                            .ok_or("Rotating triangle sweep budget exceeded")?,
                    );
                    let mut probe = a.clone();
                    let mut surface = b.clone();
                    probe.advance(t * h);
                    surface.advance(t * h);
                    let delta = sub(surface.body.position, probe.body.position);
                    clearance = gap(vertices.map(|p| {
                        local(
                            probe.body.orientation,
                            add(delta, rotate(surface.body.orientation, p), 1.),
                        )
                    }))
                    .0;
                }
                first = t;
            } else if a.radius > 0. {
                mesh::sphere_sweep(points, path, a.radius, &mut first);
            } else if let Some(t) = poly::triangle_points(
                path,
                a.body.half,
                points,
                a.body.shape == Shape::Cylinder,
                true,
            ) {
                first = first.min(t);
            }
            Ok(())
        })?;
        if let Some((gap, n)) = start {
            return Ok(path.departure_peak(&n, -gap));
        }
        Ok((first > 0. && first < 1.).then_some(first))
    }
}
