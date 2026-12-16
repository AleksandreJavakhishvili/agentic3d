//! Each rule appends object, vertex, start, end, tolerance, swing flag,
//! explicit anchor flag, xyz and source matrix at the opening instant.
//! For an implicit anchor xyz is the source vertex in local millimetres.
use super::*;
use crate::mesh_packet::transform;

fn anchor(record: &[f64]) -> Option<V> {
    match integer(record[0])? {
        0 => Some(transform(&record[4..], &record[1..4])),
        1 => Some(vec3(&record[1..])),
        _ => None,
    }
}

fn pin_error(point: V, anchor: V, swing: bool) -> f64 {
    let delta = sub(point, anchor);
    if swing {
        -delta[2]
    } else {
        length(delta)
    }
}

// One row per failed interval. Reuse the rule's swing flag and opening
// anchor record, then append the source vertex and matrix at the witness.
pub fn source_errors(packet: &mut [f64]) -> i32 {
    if packet.is_empty()
        || packet.len() % 40 != 0
        || packet.len() > 256 * 40
        || !packet.iter().all(|x| x.is_finite())
    {
        return -1;
    }
    for row in packet.chunks_exact_mut(40) {
        let Some(origin) = anchor(&row[1..21]) else {
            return -1;
        };
        if row[0] != 0. && row[0] != 1. {
            return -1;
        }
        let point = transform(&row[24..], &row[21..24]);
        let error = pin_error(point, origin, row[0] == 1.);
        if !error.is_finite() {
            return -1;
        }
        row[0] = error;
    }
    0
}

struct Pin<'a> {
    path: Vec<&'a Node<'a>>,
    shape: &'a Shape<'a>,
    vertex: usize,
    anchor: V,
    swing: bool,
    tolerance: f64,
}

impl Pin<'_> {
    // Bound one vertex instead of the whole object. In particular a planted
    // toe can be stationary while the rest of a morph target moves.
    fn measure(&self, times: [f64; 3]) -> Option<(f64, f64)> {
        let shape = self.shape;
        let mut weights = Vec::new();
        let local = times.map(|t| {
            if let Some(track) = &shape.weights {
                track.weights(if track.step { times[0] } else { t }, &mut weights);
            }
            blend(
                &shape.base[3 * self.vertex..],
                shape.deltas,
                &weights,
                shape.base.len() / 3,
                self.vertex,
            )
        });
        let mut radius = local.iter().map(|&p| length(p)).fold(0., f64::max);
        let mut travel = length(sub(local[0], local[1])).max(length(sub(local[2], local[1])));
        let mut f = ID;
        for n in self.path.iter().rev() {
            f = place(f, n, times[1])?;
        }
        for n in &self.path {
            (radius, travel) = propagate(n, times, radius, travel)
        }
        let [x, y, z] = f.at(f.origin, local[1]);
        let error = pin_error([1000. * x, -1000. * z, 1000. * y], self.anchor, self.swing);
        let bound = if travel == 0. {
            0.
        } else {
            1000. * travel + 1e-9 * (1. + radius)
        };
        (error.is_finite() && bound.is_finite()).then_some((error, bound))
    }

    fn visit(
        &self,
        a: f64,
        b: f64,
        depth: usize,
        budget: &mut usize,
        row: &mut [f64; 6],
    ) -> Option<()> {
        if row[0] < 0. {
            return Some(());
        }
        let cost = 1
            + self.path.len()
            + self
                .shape
                .weights
                .as_ref()
                .map_or(0, |t| t.values.len() / t.times.len());
        if *budget < cost {
            if row[0] > 0. {
                *row = [0., a, b, -1., 0., 0.]
            }
            *budget = 0;
            return Some(());
        }
        *budget -= cost;
        let m = a + (b - a) * 0.5;
        if a != b && (m == a || m == b) {
            if row[0] > 0. {
                *row = [0., a, b, -1., 0., 0.]
            }
            return Some(());
        }
        let (error, bound) = self.measure([a, m, b])?;
        if error > self.tolerance {
            *row = [-1., a, b, m, error, bound];
        } else if error + bound > self.tolerance {
            if depth == 0 {
                if row[0] > 0. {
                    *row = [0., a, b, m, error, bound]
                }
            } else {
                self.visit(a, m, depth - 1, budget, row)?;
                self.visit(m, b, depth - 1, budget, row)?;
            }
        }
        Some(())
    }
}

fn solve(packet: &[f64]) -> Option<Vec<[f64; 6]>> {
    let (scene, mut p) = decode(packet, 256)?;
    let mut rows = Vec::new();
    let mut budget = 10_000_000;
    for _ in 0..scene.rules {
        let r = take(&mut p, 26)?;
        let shape = scene.shapes.get(integer(r[0])?)?;
        let vertex = integer(r[1])?;
        let (start, end) = (r[2], r[3]);
        if vertex >= shape.base.len() / 3
            || start < 0.
            || start >= end
            || end > *scene.keys.last()?
            || r[4] < 0.
            || integer(r[5])? > 1
        {
            return None;
        }
        let anchor = anchor(&r[6..])?;
        let mut path = Vec::new();
        let mut id = shape.node;
        while id > 0 {
            let n = scene.nodes.get(id - 1)?;
            path.push(n);
            id = n.parent;
        }
        let pin = Pin {
            shape,
            path,
            vertex,
            anchor,
            swing: r[5] == 1.,
            tolerance: r[4],
        };
        // With fixed axes and continuous linear translations and weights,
        // the world point follows the segment joining successive keys.
        // Distance is convex and signed drop is linear, so endpoints suffice.
        let linear =
            pin.path.iter().all(|n| {
                n.rotation.times.len() == 1 && n.size.times.len() == 1 && !n.position.step
            }) && shape.weights.as_ref().is_none_or(|w| !w.step);
        let mut row = [1., 0., 0., 0., 0., 0.];
        let mut a = start;
        for b in scene
            .keys
            .iter()
            .copied()
            .filter(|&k| k > start && k < end)
            .chain([end])
        {
            pin.visit(a, a, 0, &mut budget, &mut row)?;
            if !linear {
                pin.visit(a, b, scene.depth, &mut budget, &mut row)?;
            }
            if row[0] < 0. || budget == 0 {
                break;
            }
            a = b;
        }
        pin.visit(end, end, 0, &mut budget, &mut row)?;
        rows.push(row)
    }
    Some(rows)
}

pub fn run(packet: &mut [f64]) -> i32 {
    let Some(rows) = solve(packet) else { return -1 };
    for (out, row) in packet.chunks_exact_mut(6).zip(rows) {
        out.copy_from_slice(&row)
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn source_witness_uses_opening_transform_or_absolute_anchor() {
        let mut rows = [0.; 80];
        for row in rows.chunks_exact_mut(40) {
            row[2] = 2.;
            row[5] = 3.;
            row[17] = 1.;
            row[21] = 10.;
            row[24] = 1.;
            row[38] = -4.;
        }
        rows[40] = 1.;
        rows[41] = 1.;
        rows[44] = 2.;
        assert_eq!(source_errors(&mut rows), 0);
        assert_eq!(rows[0], 5.);
        assert_eq!(rows[40], 6.);
        assert_eq!(source_errors(&mut rows[..39]), -1);
        rows[0] = 0.;
        rows[1] = 2.;
        assert_eq!(source_errors(&mut rows[..40]), -1);
        rows[1] = 0.;
        rows[21] = f64::INFINITY;
        assert_eq!(source_errors(&mut rows[..40]), -1);
    }
}
