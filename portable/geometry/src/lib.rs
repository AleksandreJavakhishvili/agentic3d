pub mod contact;
pub mod loft;
pub mod plate;
pub mod band;
pub mod cuts;

pub const ARC: f64 = 1.54;
#[derive(Default)]
pub struct Mesh {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub indices: Vec<u32>,
}

use std::f64::consts::{PI, TAU};

pub struct Placement {
    pub name: String,
    pub mesh: usize,
    pub axes: [[f64; 3]; 3],
    pub origin: [f64; 3],
    pub dimensions: [f64; 3],
}
impl Placement {
    pub fn identity(name: &str) -> Self {
        Self {
            name: name.into(),
            mesh: 0,
            axes: [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]],
            origin: [0.; 3],
            dimensions: [1.; 3],
        }
    }
    pub fn matrix(&self) -> [f64; 16] {
        let mut m = [0.; 16];
        for i in 0..3 {
            for j in 0..3 {
                m[4 * i + j] = self.axes[i][j] * self.dimensions[i];
            }
            m[12 + i] = self.origin[i];
        }
        m[15] = 1.;
        m
    }
}

pub struct Model {
    pub meshes: Vec<Mesh>,
    pub instances: Vec<Placement>,
}

use std::ops::RangeInclusive;
pub const BAND_LIMITS: [RangeInclusive<f64>; 6] = [
    14.0..=22.,
    2.4..=2.65,
    0.53..=0.61,
    28.0..=40.,
    38.0..=44.,
    0.22..=0.26,
];
pub const TORUS_LIMITS: [RangeInclusive<f64>; 2] = [1.0..=100., 0.1..=20.];
pub fn valid_cut(table: f64, crown: f64, pavilion: f64) -> bool {
    BAND_LIMITS[2].contains(&table)
        && BAND_LIMITS[3].contains(&crown)
        && BAND_LIMITS[4].contains(&pavilion)
}

pub fn ring(
    [diameter, width, table, crown, pavilion, bead]: [f64; 6],
) -> Result<Model, &'static str> {
    if !BAND_LIMITS[0].contains(&diameter)
        || !BAND_LIMITS[1].contains(&width)
        || !BAND_LIMITS[5].contains(&bead)
        || !valid_cut(table, crown, pavilion)
    {
        return Err("Invalid eternity band parameters");
    }
    let inner = diameter / 2.;
    let half = width / 2.;
    let mut instances = vec![Placement::identity("shank")];
    for side in [0., 1., -1.] {
        let row = if side == 0. {
            "face"
        } else if side > 0. {
            "upper"
        } else {
            "lower"
        };
        let r = inner + if side == 0. { 2.04 } else { 1.28 };
        let count = libm::round(2. * ARC * r / if side == 0. { 2.11 } else { 1.84 }) as usize;
        let pitch = 2. * ARC / count as f64;
        let d = (2. * (r - 0.05) * libm::sin(pitch / 2.) * 0.975).min(if side == 0. {
            2.05
        } else {
            1.735
        });
        let tilt = if side > 0. {
            0.045
        } else if side < 0. {
            PI - 0.045
        } else {
            PI / 2.
        };
        let (st, ct) = libm::sincos(tilt);
        let mut place =
            |name: String, t: f64, r: f64, z: f64, w: f64, length: f64, spin: Option<f64>| {
                let (s, c) = libm::sincos(t);
                let (u, v) = libm::sincos(spin.unwrap_or_default());
                // Column-major Rz(azimuth) Rx(tilt) Rz(spin), with scale applied last.
                let axes = [
                    [c * v - s * ct * u, s * v + c * ct * u, st * u],
                    [-c * u - s * ct * v, -s * u + c * ct * v, st * v],
                    [s * st, -c * st, ct],
                ];
                instances.push(Placement {
                    name,
                    mesh: if spin.is_some() { 1 } else { 2 },
                    axes,
                    origin: [r * s, -r * c, z],
                    dimensions: [w, w, length],
                });
            };
        for i in 0..=count {
            let t = i as f64 * pitch - ARC;
            if i < count {
                place(
                    format!("{row}-{i}"),
                    t + pitch / 2.,
                    r,
                    side * (half + 0.02),
                    d,
                    d,
                    Some(i as f64 * 0.371),
                )
            }
            for sign in [-1., 1.] {
                let id = format!("{row}-{i}-{}", if sign > 0. { "a" } else { "b" });
                if side != 0. {
                    place(
                        id,
                        t,
                        r + sign * 0.515,
                        side * 0.13,
                        bead * 0.91,
                        half + 0.085,
                        None,
                    )
                } else {
                    place(id.clone(), t, inner + 0.86, sign * 0.64, bead, 1.41, None);
                    place(
                        format!("{id}-bridge"),
                        t,
                        inner + 0.31,
                        sign * 0.34,
                        0.265,
                        1.27,
                        None,
                    );
                }
            }
        }
    }
    Ok(Model {
        meshes: vec![
            band::shank(inner, half),
            cuts::cut(0, table, crown, pavilion),
            band::claw(),
        ],
        instances,
    })
}

pub fn torus(radius: f64, tube: f64) -> Result<Model, &'static str> {
    if !TORUS_LIMITS[0].contains(&radius) || !TORUS_LIMITS[1].contains(&tube) || tube >= radius {
        return Err("Invalid torus radius or tube");
    }
    let mut g = Mesh::default();
    for j in 0..=48 {
        let (sv, cv) = libm::sincos(j as f64 / 48. * TAU);
        for i in 0..=128 {
            let (su, cu) = libm::sincos(i as f64 / 128. * TAU);
            let r = radius + tube * cv;
            g.positions
                .push([(r * cu) as f32, (r * su) as f32, (tube * sv) as f32]);
            g.normals
                .push([(cv * cu) as f32, (cv * su) as f32, sv as f32]);
            if j > 0 && i > 0 {
                let a = j * 129 + i - 1;
                g.indices
                    .extend([a, a - 129, a + 1, a - 129, a - 128, a + 1]);
            }
        }
    }
    Ok(Model {
        meshes: vec![g],
        instances: vec![Placement::identity("form")],
    })
}

/// Request [mode, six parameters]. Response starts at offset 7 with mesh count,
/// then meshes [vertices, indices, xyz..., normals..., indices...] and
/// placements [count, (mesh, ASCII length, bytes..., column-major matrix)...].
pub fn geometry_v1(p: &mut [f64]) -> i32 {
    if p.len() < 8 {
        return -1;
    }
    let result = match p[0] {
        0. => ring(p[1..7].try_into().unwrap()),
        1. => torus(p[1], p[2]),
        k if (2.0..=7.).contains(&k) && k.fract() == 0. && valid_cut(p[1], p[2], p[3]) => {
            Ok(Model {
                meshes: vec![cuts::cut(k as u32 - 2, p[1], p[2], p[3])],
                instances: vec![],
            })
        }
        _ => return -1,
    };
    let Ok(model) = result else { return -1 };
    let required = 9
        + model
            .meshes
            .iter()
            .map(|m| 2 + 6 * m.positions.len() + m.indices.len())
            .sum::<usize>()
        + model
            .instances
            .iter()
            .map(|i| 18 + i.name.len())
            .sum::<usize>();
    if required > p.len() {
        return -2;
    }
    let mut cursor = 7;
    let mut put = |v: f64| {
        p[cursor] = v;
        cursor += 1;
    };
    put(model.meshes.len() as f64);
    for mesh in model.meshes {
        put(mesh.positions.len() as f64);
        put(mesh.indices.len() as f64);
        for v in mesh.positions.iter().chain(&mesh.normals).flatten() {
            put(*v as f64)
        }
        for id in mesh.indices {
            put(id as f64)
        }
    }
    put(model.instances.len() as f64);
    for i in model.instances {
        put(i.mesh as f64);
        put(i.name.len() as f64);
        for b in i.name.bytes() {
            put(b as f64)
        }
        for v in i.matrix() {
            put(v)
        }
    }
    debug_assert_eq!(cursor, required);
    0
}
