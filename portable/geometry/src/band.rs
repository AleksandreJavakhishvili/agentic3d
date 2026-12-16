use crate::{Mesh, ARC};
use core::f64::consts::{FRAC_PI_2, PI, TAU};
use libm::{cos, sin, sqrt};

type Sample = [f64; 3]; // azimuth, radius, normal angle relative to radial
const STEPS: i32 = 8;
const STRIDE: u32 = 2 * (STEPS as u32 + 1);

fn circle(out: &mut Vec<Sample>, start: f64, end: f64, radius: f64, n: usize) {
    for i in 0..=n {
        out.push([start + (end - start) * i as f64 / n as f64, radius, 0.0]);
    }
}

pub fn shank(inner: f64, half: f64) -> Mesh {
    let lip = inner + 0.4;
    let back = inner + 2.2;
    let shoulder = 0.14;
    let a = ARC - shoulder / lip;
    let b = ARC + shoulder / back;
    let mut outline = Vec::with_capacity(402);
    circle(&mut outline, -a, a, lip, 160);
    let mut turn = Vec::with_capacity(24);
    for i in 1..=12 {
        let u = i as f64 * PI / 24.0;
        turn.push([
            a + sin(u) * shoulder / lip,
            lip + shoulder * (1.0 - cos(u)),
            -u,
        ]);
    }
    for i in (1..=12).rev() {
        let u = i as f64 * PI / 24.0;
        turn.push([
            b - sin(u) * shoulder / back,
            back - shoulder * (1.0 - cos(u)),
            -u,
        ]);
    }
    outline.extend_from_slice(&turn);
    circle(&mut outline, b, TAU - b, back, 192);
    outline.extend(turn.into_iter().rev().map(|[t, r, u]| [-t, r, -u]));

    let mut mesh = Mesh::default();
    band(&mut mesh, &outline, inner, half, 0.082);
    // Low central rail joining the shared claws to the rim.
    let rail: Vec<_> = (0..320)
        .map(|i| [TAU * i as f64 / 320.0 - a, inner + 1.07, 0.0])
        .collect();
    band(&mut mesh, &rail, inner + 0.32, 0.23, 0.055);
    mesh
}

fn band(mesh: &mut Mesh, samples: &[Sample], radius: f64, height: f64, round: f64) {
    let n = samples.len() as u32;
    let vertices = (2 * n * STRIDE) as usize;
    mesh.positions.reserve(vertices);
    mesh.normals.reserve(vertices);
    mesh.indices.reserve(vertices * 6);
    let outside = strip(mesh, samples, height, round);
    // Lead the bore at the shoulders, separating equal azimuths before reversal.
    let inside: Vec<_> = samples
        .iter()
        .enumerate()
        .rev()
        .map(|(i, &[t, _, _])| {
            let offset = if i > 0 && samples[i - 1][0] == t {
                0.00004
            } else {
                0.0
            };
            [t + 0.021 * sin(t) + offset, radius, PI]
        })
        .collect();
    let bore = strip(mesh, &inside, height, round);
    for i in 0..n {
        let j = (i + 1) % n;
        for edge in [0, STRIDE - 1] {
            let p = outside + i * STRIDE + edge;
            let q = outside + j * STRIDE + edge;
            let s = bore + (n - 1 - i) * STRIDE + edge;
            let t = bore + (n - 1 - j) * STRIDE + edge;
            mesh.indices.extend(if edge == 0 {
                [p, t, q, p, s, t]
            } else {
                [p, q, t, p, t, s]
            });
        }
    }
}

fn strip(mesh: &mut Mesh, samples: &[Sample], height: f64, round: f64) -> u32 {
    let base = mesh.positions.len() as u32;
    let section: [[f64; 4]; STRIDE as usize] = core::array::from_fn(|i| {
        let bottom = i as i32 <= STEPS;
        let k = i as i32 - STEPS - if bottom { 0 } else { 1 };
        let angle = k as f64 * PI / (2 * STEPS) as f64;
        let (s, c) = (sin(angle), cos(angle));
        let z = if bottom { -1.0 } else { 1.0 } * (height - round) + round * s;
        [round * (1.0 - c), z, c, s]
    });
    for (i, &[t, r, u]) in samples.iter().enumerate() {
        let (nx, ny) = (sin(t + u), -cos(t + u));
        let (x, y) = (r * sin(t), -r * cos(t));
        for &[inset, z, c, s] in &section {
            mesh.positions
                .push([(x - nx * inset) as f32, (y - ny * inset) as f32, z as f32]);
            mesh.normals
                .push([(nx * c) as f32, (ny * c) as f32, s as f32]);
        }
        for k in 0..STRIDE - 1 {
            let p = base + i as u32 * STRIDE + k;
            let q = base + ((i + 1) % samples.len()) as u32 * STRIDE + k;
            mesh.indices.extend([p, q, q + 1, p, q + 1, p + 1]);
        }
    }
    base
}

// LatheGeometry stores float32 attributes before BufferGeometry.rotateX.
fn rotate_x([x, y, z]: [f32; 3]) -> [f64; 3] {
    let c = cos(FRAC_PI_2);
    // The matrix sum turns negative zero at the base pole into positive zero.
    [
        x as f64 + 0.0,
        c * y as f64 - z as f64,
        y as f64 + c * z as f64,
    ]
}

pub fn claw() -> Mesh {
    const SEGMENTS: usize = 32;
    const N: usize = 16;
    let mut profile = [[0.0; 2]; N];
    profile[..5].copy_from_slice(&[
        [0.0, 0.0],
        [0.86, 0.0],
        [0.9, 0.06],
        [0.74, 0.42],
        [0.96, 0.68],
    ]);
    for (i, point) in profile[5..].iter_mut().enumerate() {
        let t = i as f64 * PI / 20.0;
        *point = [cos(t), 0.76 + 0.24 * sin(t)];
    }
    // Sum unnormalized edge normals so longer edges carry more weight.
    let mut meridian = [[0.0; 2]; N];
    for (j, pair) in profile.windows(2).enumerate() {
        for normal in &mut meridian[j..=j + 1] {
            normal[0] += pair[1][1] - pair[0][1];
            normal[1] -= pair[1][0] - pair[0][0];
        }
    }
    for [x, y] in &mut meridian {
        let inv = 1.0 / sqrt(*x * *x + *y * *y);
        *x *= inv;
        *y *= inv;
    }
    let mut mesh = Mesh {
        positions: Vec::with_capacity((SEGMENTS + 1) * N),
        normals: Vec::with_capacity((SEGMENTS + 1) * N),
        indices: Vec::with_capacity(SEGMENTS * (N - 2) * 6),
    };
    for i in 0..=SEGMENTS {
        let phi = i as f64 / SEGMENTS as f64 * TAU;
        let (s, c) = (sin(phi), cos(phi));
        let lathe = |[r, h]: [f64; 2]| rotate_x([(r * s) as f32, h as f32, (r * c) as f32]);
        for j in 0..N {
            mesh.positions.push(lathe(profile[j]).map(|v| v as f32));
            let [x, y, z] = lathe(meridian[j]);
            let inv = 1.0 / sqrt(x * x + y * y + z * z);
            mesh.normals.push([x, y, z].map(|v| (v * inv) as f32));
        }
    }
    // Retain the duplicate seam and skip the collapsed triangle at each pole.
    for i in 0..SEGMENTS {
        for j in 0..N - 1 {
            let p = (i * N + j) as u32;
            let q = p + N as u32;
            if j > 0 {
                mesh.indices.extend([p, q, p + 1]);
            }
            if j < N - 2 {
                mesh.indices.extend([q, q + 1, p + 1]);
            }
        }
    }
    mesh
}

#[cfg(test)]
mod tests {
    use super::*;

    // Reference buffers from src/ring.ts, hashed one 32-bit word at a time.
    fn hash(words: impl Iterator<Item = u32>) -> u32 {
        words.fold(0x811c9dc5u32, |h, w| {
            (h.rotate_left(5) ^ w).wrapping_mul(16777619)
        })
    }

    fn check(mesh: Mesh, count: usize, indices: usize, expected: [u32; 3]) {
        assert_eq!(mesh.positions.len(), count);
        assert_eq!(mesh.normals.len(), count);
        assert_eq!(mesh.indices.len(), indices);
        let floats = |values: &[[f32; 3]]| hash(values.iter().flatten().map(|&v| v.to_bits()));
        assert_eq!(
            [
                floats(&mesh.positions),
                floats(&mesh.normals),
                hash(mesh.indices.into_iter())
            ],
            expected
        );
    }

    #[test]
    fn claw_matches_three_lathe_and_pole_indices() {
        check(claw(), 528, 2688, [0xec92ce57, 0x0a504a97, 0x4e099c70]);
    }

    #[test]
    fn shank_matches_default_and_limits() {
        for (inner, half, pos, norm) in [
            (8.25, 1.23, 0xc527acaf, 0x02c59c97),
            (7.0, 1.2, 0x7aa44ea4, 0x2bb8b730),
            (11.0, 1.325, 0x5f7847c5, 0x25d02de0),
        ] {
            check(shank(inner, half), 25992, 155952, [pos, norm, 0x3b4d2779]);
        }
    }
}
