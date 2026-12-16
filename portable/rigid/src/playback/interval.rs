//! Bound unsigned surface distance over each glTF knot interval. All
//! channels are continuous inside [a,b), including constant STEP channels.
//! Evaluate b separately as the start of the next interval or final pose.
use super::*;
pub mod pins;
use crate::mesh_packet::{blend, meshes};
use crate::surface_gap::Tree;

struct Shape<'a> {
    node: usize,
    base: &'a [f64],
    indices: &'a [f64],
    deltas: &'a [f64],
    weights: Option<Track<'a>>,
}
struct Pair {
    left: usize,
    right: usize,
    min: f64,
    max: f64,
}
struct Pose {
    tree: Tree,
    travel: f64,
}

// Bound the displacement from the midpoint of every point in a local
// ball. Slerp and normalized linear interpolation both follow a monotone
// shortest arc. Twice the quaternion chord bounds rotation displacement
// per unit radius, including near zero where acos loses precision.
fn propagate(n: &Node, times: [f64; 3], radius: f64, travel: f64) -> (f64, f64) {
    let [a, m, b] = times;
    let pos = n.position.sample::<3>(m);
    let q = normalize(n.rotation.sample(m));
    let size = n.size.sample::<3>(m);
    let mut offset = 0f64;
    let mut angle = 0f64;
    let mut change = 0f64;
    let mut stretch = 0f64;
    for t in [a, b] {
        if !n.position.step {
            offset = offset.max(length(sub(n.position.sample(t), pos)))
        }
        if !n.rotation.step {
            let r = normalize(n.rotation.sample(t));
            let chord = |sign: f64| {
                q.iter()
                    .zip(r)
                    .map(|(x, y)| (x - sign * y).powi(2))
                    .sum::<f64>()
                    .sqrt()
            };
            angle = angle.max(2. * chord(1.).min(chord(-1.)));
        }
        let s = if n.size.step { size } else { n.size.sample(t) };
        for k in 0..3 {
            stretch = stretch.max(s[k].abs());
            change = change.max((s[k] - size[k]).abs());
        }
    }
    let reach = radius * stretch;
    (
        length(pos) + offset + reach,
        offset + stretch * travel + change * radius + angle * reach,
    )
}

impl Shape<'_> {
    fn pose(&self, nodes: &[Node], times: [f64; 3], budget: &mut usize) -> Option<Pose> {
        let mut path = Vec::new();
        let mut id = self.node;
        while id > 0 {
            let n = nodes.get(id - 1)?;
            path.push(n);
            id = n.parent;
        }
        let mut f = ID;
        for n in path.iter().rev() {
            f = place(f, n, times[1])?
        }
        let count = self.base.len() / 3;
        let weights = times.map(|t| {
            let mut active = Vec::new();
            if let Some(track) = &self.weights {
                track.weights(if track.step { times[0] } else { t }, &mut active)
            }
            active
        });
        *budget = budget.saturating_sub(
            self.indices.len()
                + count * (3 + weights.iter().map(Vec::len).sum::<usize>())
                + path.len(),
        );
        if *budget == 0 {
            return None;
        }
        let mut xyz = Vec::with_capacity(self.base.len());
        let (mut radius, mut travel) = (0f64, 0f64);
        for (i, v) in self.base.chunks_exact(3).enumerate() {
            let local = |k: usize| blend(v, self.deltas, &weights[k], count, i);
            let mid = local(1);
            radius = radius.max(length(mid));
            if self.weights.is_some() {
                for p in [local(0), local(2)] {
                    radius = radius.max(length(p));
                    travel = travel.max(length(sub(p, mid)))
                }
            }
            let [x, y, z] = f.at(f.origin, mid);
            xyz.extend([1000. * x, -1000. * z, 1000. * y]);
        }
        for n in path {
            (radius, travel) = propagate(n, times, radius, travel)
        }
        if !radius.is_finite() || !travel.is_finite() {
            return None;
        }
        // Allow roundoff when subtracting world coordinates. Report marginal
        // cases as unresolved instead of treating a tight bound as a pass.
        let travel = if travel == 0. {
            0.
        } else {
            travel * 1000. + 1e-9 * (1. + radius)
        };
        Some(Pose {
            tree: Tree::new(xyz, self.indices, true)?,
            travel,
        })
    }
}

struct Search<'a> {
    nodes: Vec<Node<'a>>,
    shapes: Vec<Shape<'a>>,
    pairs: Vec<Pair>,
    // state (1 clear, 0 unresolved, -1 violation), evaluations, interval,
    // witness time, displacement bound, then surface_gap_v1 result.
    rows: Vec<[f64; 15]>,
    budget: usize,
    remaining: usize,
}
impl Search<'_> {
    fn visit(&mut self, a: f64, b: f64, depth: usize, active: u64) -> Option<()> {
        let mid = a + (b - a) * 0.5;
        let mut poses: Vec<Option<Pose>> = (0..self.shapes.len()).map(|_| None).collect();
        let mut split = 0u64;
        for (i, pair) in self.pairs.iter().enumerate() {
            let row = &mut self.rows[i];
            if active & (1 << i) == 0 || row[0] < 0. {
                continue;
            }
            if self.remaining == 0 || self.budget == 0 {
                if row[0] > 0. {
                    row[0] = 0.;
                    row[2] = a;
                    row[3] = b;
                    row[4] = -1.
                }
                continue;
            }
            self.remaining -= 1;
            for k in [pair.left, pair.right] {
                if poses[k].is_none() {
                    poses[k] =
                        Some(self.shapes[k].pose(&self.nodes, [a, mid, b], &mut self.budget)?)
                }
            }
            let x = poses[pair.left].as_ref()?;
            let y = poses[pair.right].as_ref()?;
            let result = x.tree.distance(&y.tree, &mut self.budget)?;
            row[1] += 1.;
            let d = result[0];
            let change = x.travel + y.travel;
            if (pair.min == 0. || d - change >= pair.min) && d + change <= pair.max {
                continue;
            }
            if d < pair.min || d > pair.max {
                row[0] = -1.
            } else if depth > 0 && mid > a && mid < b {
                split |= 1 << i;
                continue;
            } else if row[0] == 0. {
                continue;
            } else {
                row[0] = 0.
            }
            row[2..6].copy_from_slice(&[a, b, mid, change]);
            row[6..].copy_from_slice(&result);
        }
        if split != 0 {
            self.visit(a, mid, depth - 1, split)?;
            self.visit(mid, b, depth - 1, split)?;
        }
        Some(())
    }
}

// Standard playback header and node tracks, then mesh records, per-object
// node/mesh indices with optional morph tracks, and pairs with limits.
struct Scene<'a> {
    nodes: Vec<Node<'a>>,
    shapes: Vec<Shape<'a>>,
    keys: Vec<f64>,
    rules: usize,
    depth: usize,
}
fn decode<'a>(mut p: &'a [f64], limit: usize) -> Option<(Scene<'a>, &'a [f64])> {
    if !p.iter().all(|x| x.is_finite()) {
        return None;
    }
    let h = take(&mut p, 6)?;
    let count = integer(h[0])?;
    let rules = integer(h[2])?;
    let depth = integer(h[3])?;
    if !(1..=4096).contains(&count)
        || !(1..=limit).contains(&rules)
        || depth > 20
        || h[1] != 2.
        || h[4] != 0.
        || h[5] <= 0.
    {
        return None;
    }
    let nodes = read_nodes(&mut p, count)?;
    let mut keys = vec![0., h[5]];
    for n in &nodes {
        for t in [&n.position, &n.rotation, &n.size] {
            keys.extend_from_slice(t.times)
        }
    }
    let header = take(&mut p, 2)?;
    let num = integer(header[0])?;
    let objects = integer(header[1])?;
    if num > objects || objects > 128 {
        return None;
    }
    let data = meshes(&mut p, num)?;
    let mut shapes = Vec::new();
    for _ in 0..objects {
        let row = take(&mut p, 3)?;
        let node = integer(row[0])?;
        let (base, indices) = *data.get(integer(row[1])?)?;
        let targets = integer(row[2])?;
        if node == 0 || node > count || targets > 128 {
            return None;
        }
        let deltas = take(&mut p, base.len().checked_mul(targets)?)?;
        let weights = if targets > 0 {
            let track = Track::channels(&mut p, targets)?;
            keys.extend_from_slice(track.times);
            Some(track)
        } else {
            None
        };
        shapes.push(Shape {
            node,
            base,
            indices,
            deltas,
            weights,
        })
    }
    keys.sort_unstable_by(f64::total_cmp);
    keys.dedup();
    if keys.last() != Some(&h[5]) || keys.len() > 30001 {
        return None;
    }
    Some((
        Scene {
            nodes,
            shapes,
            keys,
            rules,
            depth,
        },
        p,
    ))
}
fn solve(p: &[f64]) -> Option<Vec<[f64; 15]>> {
    let (
        Scene {
            nodes,
            shapes,
            mut keys,
            rules,
            depth,
        },
        mut p,
    ) = decode(p, 64)?;
    let duration = *keys.last()?;
    let objects = shapes.len();
    let mut pairs = Vec::new();
    for _ in 0..rules {
        let r = take(&mut p, 4)?;
        let (left, right) = (integer(r[0])?, integer(r[1])?);
        if left == right
            || left >= objects
            || right >= objects
            || r[2] < 0.
            || (r[3] != -1. && r[3] < r[2])
        {
            return None;
        }
        pairs.push(Pair {
            left,
            right,
            min: r[2],
            max: if r[3] < 0. { f64::INFINITY } else { r[3] },
        })
    }
    let mut row = [0.; 15];
    row[0] = 1.;
    let mut search = Search {
        nodes,
        shapes,
        pairs,
        rows: vec![row; rules],
        budget: 250_000_000,
        remaining: 65536,
    };
    // A repeated final knot includes the last instant even after a STEP.
    keys.push(duration);
    for w in keys.windows(2) {
        if search.visit(w[0], w[1], depth, u64::MAX).is_none() {
            if search.budget != 0 {
                return None;
            }
            // An interrupted visit can leave pending siblings at any depth.
            for row in &mut search.rows {
                if row[0] > 0. {
                    row[0] = 0.;
                    row[3] = duration;
                    row[4] = -1.;
                }
            }
            break;
        }
    }
    Some(search.rows)
}
pub fn run(p: &mut [f64]) -> i32 {
    let Some(rows) = solve(p) else { return -1 };
    if rows.len() * 15 > p.len() {
        return -1;
    }
    for (dest, row) in p.chunks_exact_mut(15).zip(rows) {
        dest.copy_from_slice(&row)
    }
    0
}

#[test]
fn held_jump_checks_final_pose_and_rejects_truncated_packets() {
    let mut packet = vec![2., 2., 1., 5., 0., 1.];
    for start in [0., 0.005] {
        packet.extend([0.; 7]);
        packet.extend([2., 1., 0., 1., start, 0., 0., 0., 0., 0.]);
        packet.extend([1., 0., 0., 0., 0., 0., 1.]);
        packet.extend([1., 0., 0., 1., 1., 1.]);
    }
    packet.extend([
        1., 2., 9., 3., 0., 0., 0., 0.001, 0., 0., 0., 0.001, 0., 0., 1., 2.,
    ]);
    packet.extend([1., 0., 0., 2., 0., 0., 0., 1., 0.1, -1.]);
    for end in 0..packet.len() {
        assert_eq!(run(&mut packet[..end]), -1);
    }
    assert_eq!(run(&mut packet), 0);
    assert_eq!(&packet[..5], &[-1., 2., 1., 1., 1.]);
}
