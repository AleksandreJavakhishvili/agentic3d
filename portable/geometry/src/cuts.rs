use crate::Mesh;
use core::f64::consts::PI;
use libm::{cos, pow, sin, sqrt, tan};

const RIM: f64 = 0.021;
type Point = [f64; 3];

/// Kinds in cutSchema order: round, oval, pear, cushion, princess, emerald.
/// Both angles are in degrees.
pub fn cut(kind: u32, table_ratio: f64, crown_angle: f64, pavilion_angle: f64) -> Mesh {
    let crown = tan(crown_angle * PI / 180.0);
    let pavilion = tan(pavilion_angle * PI / 180.0);
    let mut mesh = Mesh::default();
    match kind {
        0 | 1 => brilliant(&mut mesh, kind == 1, table_ratio, crown, pavilion),
        2..=5 => fancy(&mut mesh, kind, table_ratio, crown, pavilion),
        _ => unreachable!("invalid diamond cut"),
    }
    mesh
}

// Each facet owns a triangle fan with one flat normal computed before f32 conversion.
fn facet(mesh: &mut Mesh, points: &[Point]) {
    let offset = |[x, y, z]: Point| [x - points[0][0], y - points[0][1], z - points[0][2]];
    let [ax, ay, az] = offset(points[1]);
    let [bx, by, bz] = offset(points[2]);
    let n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    let length = sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    let inv = if length == 0.0 { 1.0 } else { 1.0 / length };
    let normal = n.map(|v| (v * inv) as f32);
    let start = mesh.positions.len() as u32;
    for (i, p) in points.iter().enumerate() {
        mesh.positions.push(p.map(|v| v as f32));
        mesh.normals.push(normal);
        if i >= 2 {
            let end = start + i as u32;
            mesh.indices.extend([start, end - 1, end]);
        }
    }
}

fn brilliant(mesh: &mut Mesh, oval: bool, ratio: f64, crown: f64, pavilion: f64) {
    let sectors = if oval { 12 } else { 8 };
    let step = PI / sectors as f64;
    let width = if oval { 0.7 } else { 1.0 };
    let polar = |r: f64, i: f64, h: f64| [width * r * cos(i * step), r * sin(i * step), h];
    let crown = crown * width;
    let pavilion = pavilion * width;
    let table: Vec<_> = (0..sectors)
        .map(|i| {
            polar(
                ratio / 2.0,
                (2 * i) as f64,
                RIM + crown * (0.5 - ratio / 2.0),
            )
        })
        .collect();
    let star = |j| polar(0.397, j, RIM + crown * (0.5 - 0.397 * cos(step)));
    let lower = |j| polar(0.12, j, -RIM - pavilion * (0.5 - 0.12 * cos(step)));
    let tip = [0.0, 0.0, -RIM - 0.5 * pavilion];
    facet(mesh, &table);
    for i in 0..sectors {
        let j = (2 * i) as f64;
        let s = star(j + 1.0);
        let l = lower(j + 1.0);
        facet(mesh, &[table[i], s, table[(i + 1) % sectors]]);
        facet(mesh, &[table[i], star(j - 1.0), polar(0.5, j, RIM), s]);
        facet(mesh, &[tip, l, polar(0.5, j, -RIM), lower(j - 1.0)]);
        for k in [j, j + 1.0] {
            // Intersect the half-facet plane with the unscaled circular girdle.
            let edge = |[x, y, z]: Point, h: f64| -> [Point; 5] {
                let chord = 0.5 * cos(step / 2.0);
                let angle = (k + 0.5) * step;
                let slope = (z - h) / ((x / width) * cos(angle) + y * sin(angle) - chord);
                core::array::from_fn(|m| {
                    let t = m as f64 / 4.0;
                    polar(
                        0.5,
                        k + t,
                        h + slope * (0.5 * cos((t - 0.5) * step) - chord),
                    )
                })
            };
            let top = edge(s, RIM);
            let bottom = edge(l, -RIM);
            facet(mesh, &[s, top[0], top[1], top[2], top[3], top[4]]);
            for m in 0..4 {
                facet(mesh, &[top[m], bottom[m], bottom[m + 1], top[m + 1]]);
            }
            facet(
                mesh,
                &[l, bottom[4], bottom[3], bottom[2], bottom[1], bottom[0]],
            );
        }
    }
}

fn outline(kind: u32) -> Vec<[f64; 2]> {
    match kind {
        2 => core::iter::once([0.0, 1.5])
            .chain((0..13).map(|i| {
                let t = 5.0 * PI / 6.0 + i as f64 * PI / 9.0;
                [cos(t), sin(t) - 0.5]
            }))
            .collect(),
        3 => (0..12)
            .map(|i| {
                let t = i as f64 * PI / 6.0;
                let (x, y) = (cos(t), sin(t));
                let r = pow(pow(x, 4.0) + pow(y, 4.0), -0.25);
                [r * x, r * y]
            })
            .collect(),
        4 => vec![[1.0, 1.0], [-1.0, 1.0], [-1.0, -1.0], [1.0, -1.0]],
        5 => vec![
            [1.0, 1.1],
            [0.65, 1.45],
            [-0.65, 1.45],
            [-1.0, 1.1],
            [-1.0, -1.1],
            [-0.65, -1.45],
            [0.65, -1.45],
            [1.0, -1.1],
        ],
        _ => unreachable!(),
    }
}

fn band(mesh: &mut Mesh, high: &[Point], low: &[Point]) {
    for i in 0..high.len() {
        let j = (i + 1) % high.len();
        facet(mesh, &[high[i], low[i], low[j], high[j]]);
    }
}

fn row(mesh: &mut Mesh, inner: &[Point], outer: &[Point], middle: &[Point], down: bool) {
    let mut face = |mut triangle: [Point; 3]| {
        if down {
            triangle.reverse();
        }
        facet(mesh, &triangle);
    };
    for i in 0..outer.len() {
        let j = (i + 1) % outer.len();
        let star = core::array::from_fn(|k| middle[i][k] + (middle[j][k] - middle[i][k]) * 0.5);
        face([inner[i], outer[i], star]);
        face([star, outer[i], outer[j]]);
        face([inner[j], star, outer[j]]);
        // The culet row shares one tip, so it has no fourth triangle.
        if inner[i] != inner[j] {
            face([inner[i], star, inner[j]]);
        }
    }
}

fn fancy(mesh: &mut Mesh, kind: u32, ratio: f64, crown: f64, pavilion: f64) {
    let shape = outline(kind);
    let mut diameter_sq = 0.0_f64;
    for (i, a) in shape.iter().enumerate() {
        for b in &shape[..i] {
            let dx = a[0] - b[0];
            let dy = a[1] - b[1];
            diameter_sq = diameter_sq.max(dx * dx + dy * dy);
        }
    }
    let radius = 1.0 / sqrt(diameter_sq);
    let level = |scale: f64, z: f64| -> Vec<Point> {
        let r = radius * scale;
        shape.iter().map(|[x, y]| [x * r, y * r, z]).collect()
    };
    let crown = crown * radius;
    let pavilion = pavilion * radius;
    let upper = |s: f64, lift: f64| level(s, RIM + crown * (1.0 - s + lift));
    let lower = |s: f64, drop: f64| level(s, -RIM - pavilion * (1.0 - s + drop));
    let table = upper(ratio, 0.0);
    let top = upper(1.0, 0.0);
    let bottom = lower(1.0, 0.0);
    facet(mesh, &table);
    if kind == 5 {
        let levels = [
            table,
            upper(0.74, 0.035),
            upper(0.88, 0.028),
            top,
            bottom,
            lower(0.78, 0.045),
            lower(0.54, 0.06),
            lower(0.28, 0.045),
        ];
        for pair in levels.windows(2) {
            band(mesh, &pair[0], &pair[1]);
        }
        let base = levels.last().unwrap();
        let keel = |i: usize| [0.0, shape[i][1].signum() * 0.45 * radius, -RIM - pavilion];
        for i in 0..base.len() {
            let j = (i + 1) % base.len();
            facet(mesh, &[base[i], keel(i), base[j]]);
            if keel(i)[1] != keel(j)[1] {
                facet(mesh, &[keel(i), keel(j), base[j]]);
            }
        }
        return;
    }

    band(mesh, &top, &bottom);
    row(mesh, &table, &top, &level(0.8, RIM + crown * 0.24), false);
    let culet = vec![lower(0.0, 0.0)[0]; shape.len()];
    if kind == 4 {
        let chevron = lower(0.54, 0.0);
        row(
            mesh,
            &chevron,
            &bottom,
            &level(0.78, -RIM - pavilion * 0.26),
            true,
        );
        row(
            mesh,
            &culet,
            &chevron,
            &level(0.3, -RIM - pavilion * 0.74),
            true,
        );
    } else {
        row(
            mesh,
            &culet,
            &bottom,
            &level(0.27, -RIM - pavilion * 0.77),
            true,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_mesh_sizes() {
        let sizes = [
            (544, 906),
            (816, 1362),
            (364, 414),
            (312, 354),
            (152, 162),
            (262, 384),
        ];
        for (kind, (vertices, indices)) in sizes.into_iter().enumerate() {
            let mesh = cut(kind as u32, 0.57, 34.5, 40.75);
            assert_eq!(mesh.positions.len(), vertices);
            assert_eq!(mesh.normals.len(), vertices);
            assert_eq!(mesh.indices.len(), indices);
            assert!(mesh.indices.iter().all(|&i| (i as usize) < vertices));
        }
    }

    // Reference hashes from cutGeometry in src/diamond/cuts.ts. Hash the raw
    // float32 bits followed by the indices, preserving buffer order.
    fn fingerprint(mesh: &Mesh) -> u32 {
        let attributes = mesh
            .positions
            .iter()
            .chain(&mesh.normals)
            .flatten()
            .map(|&v| v.to_bits());
        attributes
            .chain(mesh.indices.iter().copied())
            .fold(2166136261, |hash, v| (hash ^ v).wrapping_mul(16777619))
    }

    #[test]
    fn matches_typescript_in_facet_order() {
        let cases = [
            (
                0.57,
                34.5,
                40.75,
                [
                    0xdbdfcfa3, 0x0c40057b, 0x85111768, 0x6b930475, 0x7eba7dc7, 0xa9e2a108,
                ],
            ),
            (
                0.53,
                28.0,
                38.0,
                [
                    0x8750236f, 0xfb735bdf, 0xf7a13254, 0xfccb0e02, 0xb4eddb23, 0x2a3a906e,
                ],
            ),
            (
                0.61,
                40.0,
                44.0,
                [
                    0xbbeffd5b, 0x72791323, 0x534cd896, 0xfc1d8295, 0xbff654bb, 0xd94169e0,
                ],
            ),
            (
                0.583,
                32.7,
                42.3,
                [
                    0x5da5bcaf, 0xc9a05dbf, 0xd414f5f9, 0x4a06b458, 0x7673ac1b, 0xf325af6e,
                ],
            ),
        ];
        for (ratio, crown, pavilion, expected) in cases {
            for (kind, hash) in expected.into_iter().enumerate() {
                let mesh = cut(kind as u32, ratio, crown, pavilion);
                assert_eq!(fingerprint(&mesh), hash, "kind {kind}, ratio {ratio}");
            }
        }
    }
}
