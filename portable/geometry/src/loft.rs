//! Parallel convex XY control loops, interpolated along increasing Z.
//! Packet: station count, controls, axial and perimeter subdivisions,
//! then [z,x0,y0,...] per loop, then XYZ vertices and triangle indices.
fn slope(left: f64, right: f64) -> f64 {
    if left * right <= 0. {
        0.
    } else {
        2. * left * right / (left + right)
    }
}

// Monotone cubic Hermite interpolation keeps each coordinate within its
// interval. Secants use the actual station spacing, including at the ends.
fn interpolate(s: &[f64], stride: usize, i: usize, j: usize, t: f64) -> f64 {
    let x = |k: usize| s[k * stride + j];
    let dz = |k: usize| s[(k + 1) * stride] - s[k * stride];
    let sec = |k: usize| (x(k + 1) - x(k)) / dz(k);
    let d = sec(i);
    let a = if i == 0 { d } else { slope(sec(i - 1), d) };
    let b = if (i + 2) * stride == s.len() {
        d
    } else {
        slope(d, sec(i + 1))
    };
    x(i) + (x(i + 1) - x(i)) * t * t * (3. - 2. * t) + dz(i) * t * (1. - t) * ((1. - t) * a - t * b)
}

fn convex(loop_xy: &[[f64; 2]]) -> bool {
    let mut area = 0.;
    for (i, &[x, y]) in loop_xy.iter().enumerate() {
        let [u, v] = loop_xy[(i + 1) % loop_xy.len()];
        if loop_xy[..i].contains(&[x, y]) || (x == u && y == v) {
            return false;
        }
        area += x * v - y * u;
        if loop_xy
            .iter()
            .any(|&[a, b]| (u - x) * (b - y) - (v - y) * (a - x) < -1e-10)
        {
            return false;
        }
    }
    area > 1e-10
}

pub fn run(packet: &mut [f64]) -> i32 {
    let Some((header, data)) = packet.split_first_chunk_mut::<4>() else {
        return -1;
    };
    if !header.iter().all(|x| x.is_finite() && x.fract() == 0.) {
        return -1;
    }
    let [n, m, steps, round] = header.map(|x| x as usize);
    let Some(layout) = Layout::new(n, m, steps, round) else {
        return -1;
    };
    let count = layout.count();
    if data.len() != layout.input_len() + 3 * (count + 2) + 6 * count {
        return -1;
    }
    let (s, out) = data.split_at_mut(layout.input_len());
    let (vertices, faces) = out.split_at_mut(3 * (count + 2));
    let mut faces = faces.chunks_exact_mut(3);
    layout.generate(s, vertices, |a, b, c| {
        faces
            .next()
            .unwrap()
            .copy_from_slice(&[a as f64, b as f64, c as f64])
    })
}

/// Validated dimensions for direct mesh generation or the SDK packet adapter.
pub struct Layout {
    n: usize,
    m: usize,
    steps: usize,
    round: usize,
}
impl Layout {
    pub fn new(n: usize, m: usize, steps: usize, round: usize) -> Option<Self> {
        if !(2..=64).contains(&n)
            || !(3..=32).contains(&m)
            || !(1..=16).contains(&steps)
            || !(1..=12).contains(&round)
        {
            return None;
        }
        let layout = Self { n, m, steps, round };
        (layout.count() <= 65534).then_some(layout)
    }
    fn count(&self) -> usize {
        ((self.n - 1) * self.steps + 1) * self.m * self.round
    }
    fn input_len(&self) -> usize {
        self.n * (1 + 2 * self.m)
    }
    pub fn mesh(&self, stations: &[f64]) -> Result<(Vec<f64>, Vec<u32>), &'static str> {
        let mut vertices = vec![0.; 3 * (self.count() + 2)];
        let mut indices = Vec::with_capacity(6 * self.count());
        match self.generate(stations, &mut vertices, |a, b, c| {
            indices.extend([a as u32, b as u32, c as u32])
        }) {
            -1 => Err("Expected bounded loft coordinates with increasing Z"),
            -2 => Err("Expected convex counterclockwise loft sections with aligned edges"),
            _ => Ok((vertices, indices)),
        }
    }
    fn generate(
        &self,
        s: &[f64],
        vertices: &mut [f64],
        mut tri: impl FnMut(usize, usize, usize),
    ) -> i32 {
        let Self { n, m, steps, round } = *self;
        let stride = 1 + 2 * m;
        let width = m * round;
        let rows = (n - 1) * steps + 1;
        let count = self.count();
        if s.len() != self.input_len()
            || !s.iter().all(|x| x.abs() <= 10000.)
            || (1..n).any(|i| s[i * stride] <= s[(i - 1) * stride])
        {
            return -1;
        }
        let mut controls = [[0.; 2]; 32];
        let mut previous = controls;
        for r in 0..rows {
            let i = (r / steps).min(n - 2);
            let t = (r - i * steps) as f64 / steps as f64;
            let z = s[i * stride] * (1. - t) + s[(i + 1) * stride] * t;
            for (k, p) in controls[..m].iter_mut().enumerate() {
                for (axis, v) in p.iter_mut().enumerate() {
                    *v = interpolate(s, stride, i, 1 + 2 * k + axis, t)
                }
            }
            if !convex(&controls[..m]) {
                return -2;
            }
            // A reversed edge correspondence can fold the strip even when
            // the two station polygons separately pass the convexity test.
            if r > 0 {
                for k in 0..m {
                    let next = (k + 1) % m;
                    let alignment: f64 = (0..2)
                        .map(|a| {
                            (controls[next][a] - controls[k][a])
                                * (previous[next][a] - previous[k][a])
                        })
                        .sum();
                    if alignment <= 0. {
                        return -2;
                    }
                }
            }
            previous = controls;
            let mut center = [0., 0., z];
            for k in 0..width {
                let j = k / round;
                let u = (k % round) as f64 / round as f64;
                let a = 1. - u;
                let weights = [
                    a * a * a,
                    4. - 6. * u * u + 3. * u * u * u,
                    4. - 6. * a * a + 3. * a * a * a,
                    u * u * u,
                ];
                let id = r * width + k;
                for axis in 0..2 {
                    // Periodic cubic B-spline, or literal polygon vertices when round=1.
                    let value = if round == 1 {
                        controls[j][axis]
                    } else {
                        weights
                            .iter()
                            .enumerate()
                            .map(|(l, w)| w * controls[(j + m + l - 1) % m][axis])
                            .sum::<f64>()
                            / 6.
                    };
                    vertices[3 * id + axis] = value;
                    center[axis] += value / width as f64;
                }
                vertices[3 * id + 2] = z;
                let next = r * width + (k + 1) % width;
                if r > 0 {
                    tri(id - width, next - width, next);
                    tri(id - width, next, id)
                }
                if r == 0 {
                    tri(count, next, id)
                }
                if r == rows - 1 {
                    tri(count + 1, id, next)
                }
            }
            if r == 0 || r == rows - 1 {
                let at = 3 * (count + usize::from(r > 0));
                vertices[at..at + 3].copy_from_slice(&center)
            }
        }
        (count + 2) as i32
    }
}
