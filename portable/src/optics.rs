//! Face-up ray tracing, matching src/diamond/reference.ts.

type V = [f64; 3];

fn sub(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scaled(a: V, s: f64) -> V {
    a.map(|x| x * s)
}

fn advance(a: V, d: V, t: f64) -> V {
    [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t]
}

fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn longest([x, y, z]: V) -> usize {
    if x >= y && x >= z {
        0
    } else if y >= z {
        1
    } else {
        2
    }
}

struct Facet {
    vertices: [V; 3],
    normal: V,
    center: V,
}

// Preorder layout. A miss skips the entire subtree without a traversal stack.
struct Node {
    min: V,
    max: V,
    end: usize,
    leaf: std::ops::Range<usize>,
}

fn build(nodes: &mut Vec<Node>, facets: &mut [Facet], start: usize) {
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    for facet in facets.iter() {
        for p in facet.vertices {
            for i in 0..3 {
                min[i] = min[i].min(p[i]);
                max[i] = max[i].max(p[i]);
            }
        }
    }
    let index = nodes.len();
    nodes.push(Node {
        min,
        max,
        end: 0,
        leaf: 0..0,
    });
    if facets.len() <= 6 {
        nodes[index].leaf = start..start + facets.len();
    } else {
        let axis = longest(sub(max, min));
        // Stable ordering matters when two facets give exactly the same distance.
        facets.sort_by(|a, b| a.center[axis].partial_cmp(&b.center[axis]).unwrap());
        let mid = facets.len() / 2;
        let (left, right) = facets.split_at_mut(mid);
        build(nodes, left, start);
        build(nodes, right, start + mid);
    }
    nodes[index].end = nodes.len();
}

struct Ray {
    origin: V,
    direction: V,
    inv: V,
    axes: [usize; 3],
    shear: [f64; 2],
}

impl Ray {
    fn new(origin: V, direction: V) -> Self {
        let z = longest(direction.map(f64::abs));
        let (mut x, mut y) = ((z + 1) % 3, (z + 2) % 3);
        if direction[z] < 0.0 {
            std::mem::swap(&mut x, &mut y);
        }
        Self {
            origin,
            direction,
            inv: direction.map(|v| 1.0 / v),
            axes: [x, y, z],
            shear: [direction[x] / direction[z], direction[y] / direction[z]],
        }
    }

    fn intersects(&self, node: &Node) -> bool {
        let mut near = 0.0_f64;
        let mut far = f64::INFINITY;
        for i in 0..3 {
            let o = self.origin[i];
            if self.direction[i] == 0.0 {
                // Include rays on a slab boundary without multiplying zero by infinity.
                if o < node.min[i] || o > node.max[i] {
                    return false;
                }
                continue;
            }
            let a = (node.min[i] - o) * self.inv[i];
            let b = (node.max[i] - o) * self.inv[i];
            near = near.max(a.min(b));
            far = far.min(a.max(b));
            if near > far {
                return false;
            }
        }
        true
    }

    // Three.js Ray.intersectTriangle (Woop, Benthin & Wald). Project along
    // the dominant axis so adjacent facets evaluate the same edge in reverse.
    fn distance(&self, facet: &Facet) -> Option<f64> {
        let [x, y, z] = self.axes;
        let [a, b, c] = facet.vertices.map(|p| {
            let q = sub(p, self.origin);
            [
                q[x] - self.shear[0] * q[z],
                q[y] - self.shear[1] * q[z],
                q[z],
            ]
        });
        let u = c[0] * b[1] - c[1] * b[0];
        let v = a[0] * c[1] - a[1] * c[0];
        let w = b[0] * a[1] - b[1] * a[0];
        if (u < 0.0 || v < 0.0 || w < 0.0) && (u > 0.0 || v > 0.0 || w > 0.0) {
            return None;
        }
        let det = u + v + w;
        if det == 0.0 {
            return None;
        }
        let t = self.inv[z] * (u * a[2] + v * b[2] + w * c[2]) / det;
        if t < 0.0 {
            return None;
        }
        // The reference measures the rounded hit point, then recasts by that distance.
        let delta = sub(advance(self.origin, self.direction, t), self.origin);
        Some(dot(delta, delta).sqrt())
    }
}

struct Cut {
    facets: Vec<Facet>,
    nodes: Vec<Node>,
    epsilon: f64,
    ior: f64,
}

impl Cut {
    fn hit(&self, ray: &Ray) -> Option<(f64, V)> {
        let mut distance = f64::INFINITY;
        let mut nearest = None;
        let mut i = 0;
        while i < self.nodes.len() {
            let node = &self.nodes[i];
            if !ray.intersects(node) {
                i = node.end;
                continue;
            }
            for facet in &self.facets[node.leaf.clone()] {
                if let Some(t) = ray.distance(facet) {
                    if t > self.epsilon && t < distance {
                        nearest = Some((t, facet.normal));
                        distance = t;
                    }
                }
            }
            i += 1;
        }
        nearest
    }

    fn sample(&self, mut origin: V) -> u8 {
        let mut d = [0.0, 0.0, -1.0];
        for bounce in 0..=32 {
            let Some((distance, mut n)) = self.hit(&Ray::new(origin, d)) else {
                return if bounce == 0 { 0 } else { 3 };
            };
            origin = advance(origin, d, distance);
            if dot(d, n) > 0.0 {
                n = scaled(n, -1.0);
            }
            let cosine = -dot(d, n);
            let eta = if bounce == 0 {
                1.0 / self.ior
            } else {
                self.ior
            };
            let k = 1.0 - eta * eta * (1.0 - cosine * cosine);
            if k < 0.0 {
                d = advance(d, n, 2.0 * cosine);
                continue;
            }
            d = advance(scaled(d, eta), n, eta * cosine - k.sqrt());
            d = scaled(d, 1.0 / dot(d, d).sqrt());
            if bounce > 0 {
                return if d[2] > 0.0 { 1 } else { 2 };
            }
        }
        3
    }
}

/// Trace packed XYZ triples (three per triangle). Rows run from +Y to -Y.
/// Bytes encode background (0), returned (1), leaked (2), or trapped (3).
/// Invalid inputs and cuts missed by every sample return None.
pub fn trace(triangles: &[f64], size: usize, ior: f64) -> Option<Vec<u8>> {
    if !super::valid(triangles.len(), size, ior) {
        return None;
    }
    let count = size.checked_mul(size)?;
    let mut facets = Vec::new();
    facets.try_reserve_exact(triangles.len() / 9).ok()?;
    for t in triangles.chunks_exact(9) {
        if !t.iter().all(|x| x.is_finite()) {
            return None;
        }
        let a = [t[0], t[1], t[2]];
        let b = [t[3], t[4], t[5]];
        let c = [t[6], t[7], t[8]];
        let u = sub(c, b);
        let v = sub(a, b);
        let n = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        let length = dot(n, n).sqrt();
        if length == 0.0 {
            continue;
        }
        if !length.is_finite() {
            return None;
        }
        let center = std::array::from_fn(|i| (a[i] + b[i] + c[i]) * (1.0 / 3.0));
        facets.push(Facet {
            vertices: [a, b, c],
            normal: scaled(n, 1.0 / length),
            center,
        });
    }
    if facets.is_empty() {
        return None;
    }
    let mut nodes = Vec::new();
    build(&mut nodes, &mut facets, 0);
    let root = &nodes[0];
    let extent = sub(root.max, root.min);
    let span = extent[0].max(extent[1]) * 1.05;
    let center = scaled(advance(root.min, root.max, 1.0), 0.5);
    let z = root.max[2] + span;
    if span <= 0.0 || !z.is_finite() || !center.iter().all(|x| x.is_finite()) {
        return None;
    }
    let cut = Cut {
        facets,
        nodes,
        epsilon: span * 1e-9,
        ior,
    };
    let mut map = Vec::new();
    map.try_reserve_exact(count).ok()?;
    for row in 0..size {
        let y = center[1] + (0.5 - (row as f64 + 0.5) / size as f64) * span;
        for col in 0..size {
            let x = center[0] + ((col as f64 + 0.5) / size as f64 - 0.5) * span;
            map.push(cut.sample([x, y, z]));
        }
    }
    map.iter().any(|&pixel| pixel != 0).then_some(map)
}

#[cfg(test)]
mod tests {
    use super::trace;

    const FACE: [f64; 9] = [-1., -1., 0., 1., -1., 0., -1., 1., 0.];

    #[test]
    fn open_face_traps_hits_and_rows_start_at_positive_y() {
        assert_eq!(trace(&FACE, 3, 1.0).unwrap(), [3, 0, 0, 3, 3, 0, 3, 3, 3]);
    }

    #[test]
    fn shared_diagonals_and_center_vertex_have_no_cracks() {
        let corners = [[-1., -1.], [1., -1.], [1., 1.], [-1., 1.]];
        let mut slab = Vec::new();
        for z in [0., 1.] {
            for i in 0..4 {
                let [x, y] = corners[i];
                let [u, v] = corners[(i + 1) % 4];
                slab.extend([x, y, z, u, v, z, 0., 0., z]);
            }
        }
        assert_eq!(trace(&slab, 19, 2.417).unwrap(), vec![2; 19 * 19]);
    }

    #[test]
    fn right_angle_prism_switches_to_total_internal_reflection() {
        let vertices = [
            [-1., -1., 0.],
            [1., -1., 0.],
            [0., -1., -1.],
            [-1., 1., 0.],
            [1., 1., 0.],
            [0., 1., -1.],
        ];
        let indices = [
            0, 1, 4, 0, 4, 3, 0, 2, 1, 3, 4, 5, 0, 3, 5, 0, 5, 2, 1, 2, 5, 1, 5, 4,
        ];
        let prism: Vec<_> = indices.into_iter().flat_map(|i| vertices[i]).collect();
        for (ior, class) in [(1.4, 2), (1.5, 1)] {
            let map = trace(&prism, 64, ior).unwrap();
            assert_eq!(map.iter().filter(|&&p| p == class).count(), 60 * 60);
            assert_eq!(map.iter().filter(|&&p| p == 0).count(), 64 * 64 - 60 * 60);
        }
    }

    #[test]
    fn rejects_invalid_inputs_and_unsampled_geometry() {
        for ior in [0.99, f64::NAN, f64::INFINITY] {
            assert!(trace(&FACE, 1, ior).is_none());
        }
        for size in [0, usize::MAX] {
            assert!(trace(&FACE, size, 1.).is_none());
        }
        let vertical = [0., 0., 0., 0., 1., 0., 0., 0., 1.];
        for bad in [&[][..], &FACE[..8], &[0.; 9], &[f64::NAN; 9], &vertical] {
            assert!(trace(bad, 1, 1.).is_none());
        }
        let mut mixed = FACE.to_vec();
        mixed.extend([100.; 9]);
        assert_eq!(trace(&mixed, 1, 1.), Some(vec![3]));
        mixed[9] = f64::INFINITY;
        assert!(trace(&mixed, 1, 1.).is_none());
    }
}
