//! Mitered tube sections with transported axes and an optional closed seam.
mod clearance;
use super::{unit, Asset, Geometry, Vector};
use crate::scene::{dot, projection::fill_normals};
use serde::Deserialize;
use std::f64::consts::{FRAC_PI_2, TAU};

pub(in crate::scene) fn segments() -> usize {
    32
}

#[derive(Deserialize, Clone, Copy, PartialEq, Default)]
#[serde(rename_all = "lowercase")]
enum Cap {
    #[default]
    Flat,
    Round,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Radius {
    Circular(f64),
    Elliptic(Vec<[f64; 2]>),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::scene) struct Sweep {
    path: Vec<Vector>,
    radius: Radius,
    #[serde(default)]
    caps: [Cap; 2],
    #[serde(default = "segments")]
    segments: usize,
}

struct Ring {
    center: Vector,
    u: Vector,
    v: Vector,
    tip: Vector,
}

fn add(a: Vector, b: Vector, k: f64) -> Vector {
    std::array::from_fn(|i| a[i] + k * b[i])
}
fn sub(a: Vector, b: Vector) -> Vector {
    add(a, b, -1.)
}
fn cross(a: Vector, b: Vector) -> Vector {
    super::cross([0.; 3], a, b)
}
fn length(a: Vector) -> f64 {
    dot(a, a).sqrt()
}

// Minimal rotation between consecutive unit tangents. Reversals are rejected below.
fn transport(v: Vector, from: Vector, to: Vector) -> Vector {
    let axis = cross(from, to);
    let delta = cross(axis, v);
    add(
        add(v, delta, 1.),
        cross(axis, delta),
        1. / (1. + dot(from, to)),
    )
}

impl Sweep {
    pub(in crate::scene) fn spans(&self) -> usize {
        self.path.len().saturating_sub(1)
    }

    // Slice after normalization and normal generation. A material boundary
    // shares the exact original ring and never introduces an internal cap.
    pub(in crate::scene) fn slice(
        &self,
        source: &Geometry,
        [from, to]: [usize; 2],
    ) -> Result<Geometry, String> {
        let spans = self.spans();
        if from >= to || to > spans {
            return Err("Invalid sweep span range".into());
        }
        let stride = 6 * self.segments;
        let cap = if source.indices.len() == spans * stride {
            0
        } else if self.caps[0] == Cap::Round {
            stride * self.segments.div_ceil(4) - stride / 2
        } else {
            stride / 2
        };
        let start = if from == 0 { 0 } else { cap + from * stride };
        let end = if to == spans {
            source.indices.len()
        } else {
            cap + to * stride
        };
        if start == 0 && end == source.indices.len() {
            return Ok(Geometry {
                positions: source.positions.clone(),
                normals: source.normals.clone(),
                indices: source.indices.clone(),
            });
        }
        let mut remap = vec![u32::MAX; source.positions.len()];
        let mut mesh = Geometry::default();
        mesh.indices.reserve(end - start);
        for &index in &source.indices[start..end] {
            let i = index as usize;
            if remap[i] == u32::MAX {
                remap[i] = mesh.positions.len() as u32;
                mesh.positions.push(source.positions[i]);
                mesh.normals.push(source.normals[i]);
            }
            mesh.indices.push(remap[i]);
        }
        Ok(mesh)
    }

    fn sections(&self) -> Result<(Vec<Ring>, bool, f64), String> {
        let mut path = self.path.clone();
        let n = path.len();
        if !(2..=128).contains(&n)
            || !(6..=96).contains(&self.segments)
            || path.iter().flatten().any(|v| v.abs() > 10000.)
        {
            return Err("Invalid sweep path or segment count".into());
        }
        let closed = length(sub(path[0], path[n - 1])) < 1e-9;
        if closed {
            if n < 4 || self.caps.contains(&Cap::Round) {
                return Err("Closed sweep needs three spans and no round caps".into());
            }
            path[n - 1] = path[0];
        }
        let radii = match &self.radius {
            Radius::Circular(r) => vec![[*r; 2]; n],
            Radius::Elliptic(pairs) => {
                if pairs.len() != n
                    || (closed && (pairs[0] != pairs[n - 1] || pairs.iter().any(|[a, b]| a != b)))
                {
                    return Err("Invalid sweep section radii".into());
                }
                pairs.clone()
            }
        };
        if radii
            .iter()
            .flatten()
            .any(|r| !(0.001..=10000.).contains(r))
        {
            return Err("Invalid sweep radius".into());
        }
        let mut directions = Vec::with_capacity(n - 1);
        for pair in path.windows(2) {
            let delta = sub(pair[1], pair[0]);
            if length(delta) < 0.0001 {
                return Err("Repeated path point".into());
            }
            directions.push(unit(delta).ok_or("Invalid sweep direction")?);
        }
        let axis = directions[n - 2];
        let mut tangent = if closed { axis } else { directions[0] };
        let anchor = if tangent[2].abs() > 0.9 {
            [1., 0., 0.]
        } else {
            [0., 0., 1.]
        };
        let start = unit(cross(anchor, tangent)).ok_or("Invalid sweep basis")?;
        let mut u = start;
        let mut v = cross(tangent, u);
        let mut rings = Vec::with_capacity(n);
        for (i, center) in path.into_iter().enumerate() {
            let next =
                directions
                    .get(i)
                    .copied()
                    .unwrap_or(if closed { directions[0] } else { tangent });
            let plane = unit(add(tangent, next, 1.)).ok_or("Reversed sweep")?;
            let cosine = dot(plane, tangent);
            if cosine <= 0.05 {
                return Err("Path reverses too sharply".into());
            }
            let project =
                |a: Vector, r: f64| add(a, tangent, -dot(a, plane) / cosine).map(|x| x * r);
            let [rx, ry] = radii[i];
            let tip = if i == 0 && self.caps[0] == Cap::Round {
                tangent.map(|x| -x * rx.min(ry))
            } else if i == n - 1 && self.caps[1] == Cap::Round {
                tangent.map(|x| x * rx.min(ry))
            } else {
                [0.; 3]
            };
            rings.push(Ring {
                center,
                u: project(u, rx),
                v: project(v, ry),
                tip,
            });
            u = transport(u, tangent, next);
            v = transport(v, tangent, next);
            tangent = next;
        }
        clearance::check(
            &rings,
            &directions,
            closed,
            matches!(self.radius, Radius::Elliptic(_)),
        )?;
        // Distribute residual rotation over the loop to avoid twisting the seam.
        let twist = if closed {
            let last = rings.pop().unwrap().u;
            let end = add(last, axis, -dot(last, axis));
            dot(cross(end, start), axis).atan2(dot(end, start))
        } else {
            0.
        };
        Ok((rings, closed, twist))
    }

    fn asset(&self) -> Result<Asset, String> {
        let (rings, closed, twist) = self.sections()?;
        let n = self.segments;
        let mut positions = Vec::new();
        let mut indices = Vec::new();
        let mut loops = Vec::new();
        let mut push = |ring: &Ring, angle: f64, step: usize, steps: usize| {
            let start = (positions.len() / 3) as u32;
            if step == steps {
                positions.extend(add(ring.center, ring.tip, 1.));
            } else {
                let (rise, radius) = (FRAC_PI_2 * step as f64 / steps as f64).sin_cos();
                let center = add(ring.center, ring.tip, rise);
                for j in 0..n {
                    let (s, c) = (TAU * j as f64 / n as f64 + angle).sin_cos();
                    positions.extend(add(add(center, ring.u, c * radius), ring.v, s * radius));
                }
            }
            loops.push((start, positions.len() as u32 / 3 - start));
        };
        let steps = |cap| if cap == Cap::Round { n.div_ceil(4) } else { 1 };
        if !closed {
            let count = steps(self.caps[0]);
            for k in (1..=count).rev() {
                push(&rings[0], 0., k, count);
            }
        }
        for (i, ring) in rings.iter().enumerate() {
            push(ring, twist * i as f64 / rings.len() as f64, 0, 1);
        }
        if !closed {
            let count = steps(self.caps[1]);
            for k in 1..=count {
                push(rings.last().unwrap(), 0., k, count);
            }
        } else {
            loops.push(loops[0]);
        }
        for pair in loops.windows(2) {
            super::bridge(&mut indices, pair[0], pair[1]);
        }
        Ok(Asset {
            positions,
            indices,
            normals: None,
            reference: None,
        })
    }

    pub(in crate::scene) fn placement(&self) -> Result<(Vector, Vector), String> {
        let bounds = self.asset()?.bounds()?;
        Ok((add(bounds.min, bounds.extent, 0.5), bounds.extent))
    }

    pub(in crate::scene) fn geometry(&self) -> Result<Geometry, String> {
        let mut geometry = self.asset()?.geometry()?;
        fill_normals(&mut geometry);
        Ok(geometry)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn build(options: Value) -> Result<Geometry, String> {
        serde_json::from_value::<Sweep>(options).unwrap().geometry()
    }

    #[test]
    fn reject_bad_sections_and_nonlocal_contact() {
        for shape in [
            json!({"path":[[0,0,0],[0,0,0]],"radius":1}),
            json!({"path":[[0,0,0],[0,0,1]],"radius":[[1,1]]}),
            json!({"path":[[0,0,0],[1,0,0],[1,1,0]],"radius":2}),
            json!({"path":[[0,0,0],[10,10,0],[0,10,0],[10,0,0]],"radius":0.2}),
            json!({"path":[[0,0,0],[10,0,0],[10,10,0],[0,0,0]],"radius":1,"caps":["flat","round"]}),
        ] {
            assert!(build(shape.clone()).is_err(), "{shape}");
        }
    }

    #[test]
    fn transported_sections_and_twisted_loop_have_closed_seams() {
        for shape in [
            json!({"path":[[0,0,0],[0,0,20],[5,0,26]],"radius":[[1,2],[1,3],[2,2]],"caps":["round","flat"]}),
            json!({"path":[[0,0,0],[10,0,0],[10,10,4],[0,7,0],[0,0,0]],"radius":0.4}),
        ] {
            let mesh = build(shape).unwrap();
            let mut edges = std::collections::HashSet::new();
            for t in mesh.indices.chunks_exact(3) {
                for i in 0..3 {
                    assert!(edges.insert((t[i], t[(i + 1) % 3])));
                }
            }
            assert!(edges.iter().all(|&(i, j)| edges.contains(&(j, i))));
            assert_eq!(mesh.normals.len(), mesh.positions.len());
        }
    }
}
