//! Shared scene validation, geometry and world transforms.
mod animation;
pub(crate) mod physics;
pub(crate) use animation::sample;
mod asset;
mod crease;
mod extrude;
mod generators;
mod plate;
mod prefab;
mod rounded_box;
pub(crate) use generators::{describe_generators, normalize};
#[cfg(not(target_arch = "wasm32"))]
pub mod cad;
#[cfg(not(target_arch = "wasm32"))]
pub(crate) mod contact;
#[cfg(not(target_arch = "wasm32"))]
pub mod glb;
#[cfg(not(target_arch = "wasm32"))]
pub(crate) mod ground;
#[cfg(not(target_arch = "wasm32"))]
mod mesh_packet;
#[cfg(not(target_arch = "wasm32"))]
mod meter_mask;
mod projection;
#[cfg(not(target_arch = "wasm32"))]
pub mod render;
#[cfg(any(feature = "web-export", target_arch = "wasm32"))]
mod viewport;
pub use asset::obj::import_obj;
use asset::Asset;
use serde::de::{self, MapAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{json, Value};
use std::{collections::BTreeMap, f64::consts::TAU, fmt, marker::PhantomData};

type Vector = [f64; 3];
type Names<T> = BTreeMap<String, T>;

// Serde's derived struct parser also accepts positional arrays. Only allow
// JSON objects, and reject duplicate record names before inserting them.
struct Object<T>(T);
impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Fields<T>(PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for Fields<T> {
            type Value = Object<T>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<M: MapAccess<'de>>(self, map: M) -> Result<Self::Value, M::Error> {
                T::deserialize(de::value::MapAccessDeserializer::new(map)).map(Object)
            }
        }
        d.deserialize_map(Fields(PhantomData))
    }
}

pub(crate) fn valid_name(name: &str) -> bool {
    !(name.len() > 64
        || !name.starts_with(|c: char| c.is_ascii_alphabetic())
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        || matches!(
            name,
            "constructor"
                | "hasOwnProperty"
                | "isPrototypeOf"
                | "propertyIsEnumerable"
                | "toLocaleString"
                | "toString"
                | "valueOf"
        ))
}

fn records<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Names<T>, D::Error> {
    struct Records<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Records<T> {
        type Value = Names<T>;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("named objects")
        }
        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
            let mut out = Names::new();
            while let Some(name) = map.next_key::<String>()? {
                if !valid_name(&name) || out.contains_key(&name) {
                    return Err(de::Error::custom(format!(
                        "invalid or duplicate name: {name}"
                    )));
                }
                out.insert(name, map.next_value::<Object<T>>()?.0);
            }
            Ok(out)
        }
    }
    d.deserialize_map(Records(PhantomData))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scene {
    version: u8,
    name: String,
    generator: String,
    parameters: BTreeMap<String, f64>,
    #[serde(deserialize_with = "records")]
    materials: Names<Material>,
    #[serde(default, deserialize_with = "records")]
    assets: Names<Asset>,
    #[serde(default, deserialize_with = "records")]
    shapes: Names<generators::Profile>,
    #[serde(default, deserialize_with = "records")]
    parts: Names<Part>,
    #[serde(default, deserialize_with = "records")]
    prefabs: Names<prefab::Definition>,
    #[serde(default, deserialize_with = "records")]
    instances: Names<prefab::Placement>,
    camera: Object<Camera>,
    #[serde(deserialize_with = "records")]
    lights: Names<Light>,
    exposure: f64,
    #[serde(default, deserialize_with = "present")]
    environment: Option<Object<Environment>>,
    #[serde(default, deserialize_with = "present")]
    animation: Option<Object<animation::Clip>>,
    #[serde(default, deserialize_with = "present")]
    physics: Option<Object<physics::Config>>,
    #[serde(default, deserialize_with = "present")]
    game: Option<Object<physics::replay::Game>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Environment {
    #[serde(default, deserialize_with = "present")]
    strength: Option<f64>,
    #[serde(default)]
    yaw: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Camera {
    eye: Vector,
    target: Vector,
    span: f64,
    #[serde(default)]
    aperture: f64,
    focus_distance: Option<f64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Light {
    position: Vector,
    #[serde(default)]
    target: Vector,
    #[serde(default)]
    roll: f64,
    #[serde(default, deserialize_with = "present")]
    height: Option<f64>,
    size: f64,
    power: f64,
    color: String,
}

// Optional fields may be absent but may not be null.
fn present<'de, T: Deserialize<'de>, D: Deserializer<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Material {
    kind: String,
    color: String,
    roughness: f64,
    #[serde(default, deserialize_with = "present")]
    ior: Option<f64>,
    #[serde(default)]
    dispersion: f64,
    #[serde(default, rename = "attenuationDistance", deserialize_with = "present")]
    attenuation_distance: Option<f64>,
    grain: Option<Object<Grain>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Grain {
    scale: f64,
    #[serde(default)]
    pigment: f64,
    #[serde(default)]
    roughness: f64,
    #[serde(default)]
    bump: f64,
}

#[derive(Deserialize, serde::Serialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(try_from = "String", rename_all = "lowercase")]
enum Shape {
    Box,
    Sphere,
    Cylinder,
    Cone,
    Mesh,
    Procedural,
    #[serde(skip_serializing)]
    Generated(usize),
}

impl TryFrom<String> for Shape {
    type Error = String;
    fn try_from(value: String) -> Result<Self, String> {
        match value.as_str() {
            "box" => Ok(Self::Box),
            "sphere" => Ok(Self::Sphere),
            "cylinder" => Ok(Self::Cylinder),
            "cone" => Ok(Self::Cone),
            "mesh" => Ok(Self::Mesh),
            "procedural" => Ok(Self::Procedural),
            _ => Err(format!("unsupported shape: {value}")),
        }
    }
}

#[derive(Deserialize, serde::Serialize, Clone)]
#[serde(deny_unknown_fields)]
struct Part {
    shape: Shape,
    #[serde(default, deserialize_with = "present")]
    #[serde(skip_serializing_if = "Option::is_none")]
    asset: Option<String>,
    #[serde(
        default,
        rename = "sweepSpans",
        skip_serializing_if = "Option::is_none"
    )]
    sweep_spans: Option<[usize; 2]>,
    material: String,
    position: Vector,
    dimensions: Vector,
    #[serde(default)]
    rotation: Vector,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent: Option<String>,
}

fn color(hex: &str) -> Result<[f64; 4], String> {
    if hex.len() != 7
        || !hex.starts_with('#')
        || !hex.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
    {
        return Err(format!("invalid color: {hex}"));
    }
    let mut rgba = [1.; 4];
    for (i, channel) in rgba[..3].iter_mut().enumerate() {
        let x = u8::from_str_radix(&hex[1 + 2 * i..3 + 2 * i], 16).unwrap() as f64 / 255.;
        *channel = if x <= 0.04045 {
            x / 12.92
        } else {
            ((x + 0.055) / 1.055).powf(2.4)
        };
    }
    Ok(rgba)
}

fn coordinates(v: Vector) -> bool {
    v.iter().all(|x| x.abs() <= 10000.)
}

fn validate_surfaces(materials: &Names<Material>, lights: &Names<Light>) -> Result<(), String> {
    for (name, l) in lights {
        color(&l.color)?;
        if !coordinates(l.position)
            || !coordinates(l.target)
            || l.position == l.target
            || l.roll.abs() > 10000.
            || !(0.0..=1e6).contains(&l.power)
            || ![l.size, l.height.unwrap_or(l.size)]
                .iter()
                .all(|x| (0.01..=1000.).contains(x))
        {
            return Err(format!("invalid light: {name}"));
        }
    }
    for (name, m) in materials {
        if let Some(Object(g)) = &m.grain {
            if !(0.001..=10000.).contains(&g.scale)
                || [g.pigment, g.roughness, g.bump]
                    .iter()
                    .any(|x| !(0.0..=1.0).contains(x))
            {
                return Err(format!("Invalid grain: {name}"));
            }
        }
        color(&m.color)?;
        if !matches!(m.kind.as_str(), "metal" | "matte" | "glass")
            || !(0.0..=0.2).contains(&m.dispersion)
            || !(0.0..=1.).contains(&m.roughness)
            || !(1.0..=5.).contains(&m.ior.unwrap_or(1.5))
            || m.attenuation_distance
                .is_some_and(|mm| !(0.001..=1_000_000.).contains(&mm))
            || ((m.ior.is_some() || m.attenuation_distance.is_some()) && m.kind != "glass")
        {
            return Err(format!("invalid material: {name}"));
        }
    }
    Ok(())
}
fn unqualify<'a>(key: &'a str, collection: &str) -> Option<&'a str> {
    key.strip_prefix(collection)?.strip_prefix('.')
}

// Return one actionable correction without echoing the input or listing every asset.
fn part_asset<'a, T>(
    part: &str,
    asset: Option<&str>,
    collection: &str,
    records: &'a Names<T>,
) -> Result<&'a T, String> {
    if let Some(key) = asset {
        if let Some(value) = records.get(key) {
            return Ok(value);
        }
        if let Some(short) = unqualify(key, collection).filter(|s| records.contains_key(*s)) {
            return Err(format!(
                r#"parts.{part}.asset: use "{short}" instead of "{key}""#
            ));
        }
    }
    Err(format!("parts.{part}.asset must be a key in {collection}"))
}

impl Scene {
    fn validate(&self) -> Result<(), String> {
        if let Some(Object(clip)) = &self.animation {
            clip.validate(self)?;
        }
        if let Some(Object(game)) = &self.game {
            physics::replay::validate(self, game)?;
        } else if let Some(Object(config)) = &self.physics {
            config.world(self)?;
        }
        if self.version != 1 {
            return Err("expected version 1 scene".into());
        }
        if !(1..=80).contains(&self.name.trim().encode_utf16().count())
            || (self.parts.is_empty() && self.generator == "assembly")
        {
            return Err("assembly requires a name and at least one part".into());
        }
        if let Some(Object(env)) = &self.environment {
            if !(0.0..=20.).contains(&env.strength.unwrap_or(1.)) || env.yaw.abs() > 10000. {
                return Err("Invalid environment".into());
            }
        }
        let c = &self.camera.0;
        if !coordinates(c.eye)
            || !coordinates(c.target)
            || (0..3)
                .map(|i| (c.eye[i] - c.target[i]).powi(2))
                .sum::<f64>()
                < 1e-6
            || !(0.01..=10000.).contains(&c.span)
            || !(0.0..=10000.).contains(&c.aperture)
            || !(0.001..=40000.).contains(&c.focus_distance.unwrap_or(1.))
            || !(-8.0..=8.).contains(&self.exposure)
        {
            return Err("invalid camera or exposure".into());
        }
        validate_surfaces(&self.materials, &self.lights)?;
        for (name, p) in &self.parts {
            if p.sweep_spans.is_some() && p.shape != Shape::Procedural {
                return Err(format!("Expected sweep for {name}"));
            }
            if p.shape == Shape::Mesh {
                part_asset(name, p.asset.as_deref(), "assets", &self.assets)?;
            } else if p.shape == Shape::Procedural {
                let profile = part_asset(name, p.asset.as_deref(), "shapes", &self.shapes)?;
                if let Some([from, to]) = p.sweep_spans {
                    if !matches!(profile,generators::Profile::Sweep(s) if from<to && to<=s.spans())
                    {
                        return Err(format!("Invalid sweep span range for {name}"));
                    }
                }
                if let generators::Profile::Plate(plate) = profile {
                    if plate.size != p.dimensions {
                        return Err(format!("Plate dimensions must match size for {name}"));
                    }
                }
            } else if p.asset.is_some() {
                return Err(format!("Unexpected asset on primitive {name}"));
            }
            if !coordinates(p.position)
                || !coordinates(p.rotation)
                || !p.dimensions.iter().all(|x| (0.001..=10000.).contains(x))
            {
                return Err(format!("invalid transform: {name}"));
            }
            if !self.materials.contains_key(&p.material) {
                return Err(format!("missing material: {}", p.material));
            }
        }
        Ok(())
    }
}

// Rigid world poses in column-major order. Apply dimensions only after
// composing parents, so resizing a part never moves its descendants.
#[derive(Clone, Copy)]
struct Pose {
    axes: [Vector; 3],
    origin: Vector,
}

fn dot(a: Vector, b: Vector) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn quaternion(rotation: Vector) -> [f64; 4] {
    let [(x, a), (y, b), (z, c)] = rotation.map(|v| (v.to_radians() * 0.5).sin_cos());
    [
        x * b * c + a * y * z,
        a * y * c - x * b * z,
        a * b * z + x * y * c,
        a * b * c - x * y * z,
    ]
}

impl Pose {
    fn local(part: &Part) -> Self {
        Self::from_xyz(part.position, part.rotation)
    }

    fn from_xyz(origin: Vector, rotation: Vector) -> Self {
        let [(sx, cx), (sy, cy), (sz, cz)] = rotation.map(|a| a.to_radians().sin_cos());
        Self {
            axes: [
                [cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz],
                [-cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz],
                [sy, -sx * cy, cx * cy],
            ],
            origin,
        }
    }

    fn rotate(self, v: Vector) -> Vector {
        std::array::from_fn(|i| {
            self.axes[0][i] * v[0] + self.axes[1][i] * v[1] + self.axes[2][i] * v[2]
        })
    }
    fn position(self, point: [f32; 3], dimensions: Vector) -> Vector {
        let delta = self.rotate(std::array::from_fn(|k| f64::from(point[k]) * dimensions[k]));
        std::array::from_fn(|k| self.origin[k] + delta[k])
    }
    fn compose(self, child: Self) -> Self {
        let rotate = |v| self.rotate(v);
        let offset: Vector = rotate(child.origin);
        Self {
            axes: child.axes.map(rotate),
            origin: std::array::from_fn(|i| self.origin[i] + offset[i]),
        }
    }

    fn matrix(self, dimensions: Vector) -> [f64; 16] {
        let mut m = [0.; 16];
        for i in 0..3 {
            for j in 0..3 {
                m[4 * i + j] = self.axes[i][j] * dimensions[i];
            }
            m[12 + i] = self.origin[i];
        }
        m[15] = 1.;
        m
    }
}

fn world_pose<'a>(
    mut name: &'a str,
    parts: &'a Names<Part>,
    cache: &mut BTreeMap<&'a str, Option<Pose>>,
) -> Result<Pose, String> {
    let mut path = Vec::new();
    let mut parent = loop {
        if let Some(pose) = cache.get(name) {
            break Some(pose.ok_or_else(|| format!("parent cycle at {name}"))?);
        }
        let part = parts
            .get(name)
            .ok_or_else(|| format!("missing parent: {name}"))?;
        cache.insert(name, None);
        path.push((name, part));
        match part.parent.as_deref() {
            Some(next) => name = next,
            None => break None,
        }
    };
    for (key, part) in path.into_iter().rev() {
        let local = Pose::local(part);
        parent = Some(parent.map_or(local, |p| p.compose(local)));
        cache.insert(key, parent);
    }
    Ok(parent.unwrap())
}

#[derive(Default)]
struct Geometry {
    positions: Vec<[f32; 3]>,
    normals: Vec<[f32; 3]>,
    indices: Vec<u32>,
}

impl Geometry {
    fn new(shape: Shape) -> Self {
        let mut g = Geometry::default();
        match shape {
            Shape::Mesh | Shape::Generated(_) | Shape::Procedural => {
                unreachable!("custom meshes use source geometry")
            }
            Shape::Box => g.cube(),
            Shape::Sphere => g.sphere(),
            Shape::Cylinder | Shape::Cone => g.cylinder(shape == Shape::Cone),
        }
        g
    }

    fn vertex(&mut self, p: Vector, n: Vector) -> u32 {
        let index = self.positions.len() as u32;
        self.positions.push(p.map(|x| x as f32));
        self.normals.push(n.map(|x| x as f32));
        index
    }

    fn cube(&mut self) {
        // Triangle IDs are part of the scene contract for mesh support rules.
        // Follow the SDK face order (+X,-X,+Y,-Y,+Z,-Z) and diagonals.
        for (axis, u, v) in [(0, 2, 1), (1, 0, 2), (2, 0, 1)] {
            for sign in [1., -1.] {
                let mut n = [0.; 3];
                n[axis] = sign;
                let i = self.positions.len() as u32;
                for (a, b) in [(-1., 1.), (1., 1.), (-1., -1.), (1., -1.)] {
                    let mut p = n;
                    p[u] = a * [-sign, 1., sign][axis];
                    p[v] = b * [1., -sign, 1.][axis];
                    self.vertex(p.map(|x| x * 0.5), n);
                }
                self.indices.extend([i, i + 2, i + 1, i + 2, i + 3, i + 1]);
            }
        }
    }

    fn sphere(&mut self) {
        const SEG: u32 = 48;
        const ROWS: u32 = 32;
        for row in 0..=ROWS {
            let (s, c) = (std::f64::consts::PI * row as f64 / ROWS as f64).sin_cos();
            for col in 0..SEG {
                let (y, x) = (TAU * col as f64 / SEG as f64).sin_cos();
                let n = if row == ROWS {
                    [0., -1., 0.]
                } else {
                    [s * x, c, -s * y]
                };
                let a = self.vertex(n.map(|x| x * 0.5), n);
                if row == ROWS {
                    continue;
                }
                let b = row * SEG + (col + 1) % SEG;
                if row > 0 {
                    self.indices.extend([a, a + SEG, b]);
                }
                if row + 1 < ROWS {
                    self.indices.extend([b, a + SEG, b + SEG]);
                }
            }
        }
    }

    fn cylinder(&mut self, cone: bool) {
        const SEG: u32 = 64;
        let slope: f64 = if cone { 0.5 } else { 0. };
        let length = slope.hypot(1.);
        let ring = |i: u32| (TAU * i as f64 / SEG as f64).sin_cos();
        for i in 0..SEG {
            let (y, x) = ring(i);
            let n = [x / length, y / length, slope / length];
            let a = self.vertex([x * 0.5, y * 0.5, -0.5], n);
            self.vertex([x * (0.5 - slope), y * (0.5 - slope), 0.5], n);
            let b = 2 * ((i + 1) % SEG);
            self.indices.extend([a, b, a + 1]);
            if !cone {
                self.indices.extend([a + 1, b, b + 1]);
            }
        }
        for sign in [-1., 1.] {
            if cone && sign > 0. {
                break;
            }
            let n = [0., 0., sign];
            let center = self.vertex([0., 0., sign * 0.5], n);
            for i in 0..SEG {
                let (y, x) = ring(i);
                let a = self.vertex([x * 0.5, y * sign * 0.5, sign * 0.5], n);
                self.indices.extend([center, a, center + 1 + (i + 1) % SEG]);
            }
        }
    }
}

type Key<'a> = (Shape, Option<&'a str>, Option<[usize; 2]>);
impl Part {
    fn key(&self) -> Key<'_> {
        (self.shape, self.asset.as_deref(), self.sweep_spans)
    }
}

fn parse(source: &str) -> Result<Scene, String> {
    let Object(mut scene): Object<Scene> =
        serde_json::from_str(source).map_err(|e| e.to_string())?;
    prefab::expand(&mut scene, Some(source), |_, _| {})?;
    scene.validate()?;
    Ok(scene)
}

struct Instance<'a> {
    name: std::borrow::Cow<'a, str>,
    mesh: Key<'a>,
    material: &'a str,
    pose: Pose,
    dimensions: Vector,
}

struct Frame<'a> {
    meshes: BTreeMap<Key<'a>, Geometry>,
    instances: Vec<Instance<'a>>,
}

#[cfg(not(target_arch = "wasm32"))]
fn extents(frame: &Frame<'_>, part: &Instance<'_>) -> (Vector, Vector, Vector) {
    // Keep the first actual bottom vertex for contact reports. The AABB corner may be empty.
    let mut bottom = [f64::INFINITY; 3];
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    let mesh = &frame.meshes[&part.mesh];
    for &index in &mesh.indices {
        let v = part
            .pose
            .position(mesh.positions[index as usize], part.dimensions);
        if v[2] < bottom[2] {
            bottom = v;
        }
        for k in 0..3 {
            low[k] = low[k].min(v[k]);
            high[k] = high[k].max(v[k]);
        }
    }
    (low, high, bottom)
}

fn evaluate<'a>(scene: &'a Scene, source: Option<&'a Value>) -> Result<Frame<'a>, String> {
    let mut meshes = BTreeMap::new();
    let mut instances = Vec::with_capacity(scene.parts.len());
    if let Some(model) = generators::generate(scene)? {
        for (i, g) in model.meshes.into_iter().enumerate() {
            meshes.insert((Shape::Generated(i), None, None), g.into());
        }
        for item in model.instances {
            if scene.parts.contains_key(&item.name) {
                return Err(format!("Duplicate generated object {}", item.name));
            }
            let material = match scene.generator.as_str() {
                "torus" => "surface",
                _ if item.mesh == 1 => "stone",
                _ => "metal",
            };
            if !scene.materials.contains_key(material) {
                return Err(format!("Missing material {material}"));
            }
            instances.push(Instance {
                name: item.name.into(),
                mesh: (Shape::Generated(item.mesh), None, None),
                material,
                pose: Pose {
                    origin: item.origin,
                    axes: item.axes,
                },
                dimensions: item.dimensions,
            });
        }
    }
    for (name, asset) in &scene.assets {
        meshes.insert(
            (Shape::Mesh, Some(name.as_str()), None),
            asset.geometry().map_err(|e| format!("Asset {name}: {e}"))?,
        );
    }
    for (name, shape) in &scene.shapes {
        meshes.insert(
            (Shape::Procedural, Some(name.as_str()), None),
            shape
                .geometry()
                .map_err(|e| format!("shapes.{name}: {e}"))?,
        );
    }
    let mut poses = BTreeMap::new();
    let mut append = |name: &'a String| -> Result<(), String> {
        let part = &scene.parts[name];
        let pose = world_pose(name, &scene.parts, &mut poses)?;
        if let Some(range) = part.sweep_spans {
            if !meshes.contains_key(&part.key()) {
                let asset = part.asset.as_deref().ok_or("Missing sweep")?;
                let original = &meshes[&(Shape::Procedural, Some(asset), None)];
                let slice = scene.shapes[asset].slice(original, range)?;
                meshes.insert(part.key(), slice);
            }
        } else {
            meshes
                .entry(part.key())
                .or_insert_with(|| Geometry::new(part.shape));
        }
        instances.push(Instance {
            name: name.as_str().into(),
            mesh: part.key(),
            material: &part.material,
            pose,
            dimensions: part.dimensions,
        });
        Ok(())
    };
    // Preserve authored traversal order for the ray tracer's acceleration structure.
    if let Some(parts) = source.and_then(|s| s["parts"].as_object()) {
        for name in parts.keys() {
            append(name)?
        }
        for name in scene.parts.keys().filter(|name| !parts.contains_key(*name)) {
            append(name)?
        }
    } else {
        for name in scene.parts.keys() {
            append(name)?
        }
    }
    Ok(Frame { meshes, instances })
}

pub fn counts(source: &str) -> Result<(usize, usize), String> {
    let scene = parse(source)?;
    let frame = evaluate(&scene, None)?;
    let triangles = frame
        .instances
        .iter()
        .map(|part| frame.meshes[&part.mesh].indices.len() / 3)
        .sum();
    Ok((frame.instances.len(), triangles))
}

pub fn audit(
    source: &str,
    revision: i64,
    asset: Option<&str>,
    offset: usize,
    limit: usize,
) -> Result<Value, String> {
    let scene = parse(source)?;
    if asset.is_some_and(|name| !scene.assets.contains_key(name)) {
        return Err("Unknown mesh asset".into());
    }
    let total = if asset.is_some() {
        1
    } else {
        scene.assets.len()
    };
    let mut meshes = Vec::new();
    for (name, data) in scene
        .assets
        .iter()
        .filter(|(k, _)| asset.is_none_or(|a| a == k.as_str()))
        .skip(offset)
        .take(limit)
    {
        data.geometry()?;
        meshes.push(data.audit(name));
    }
    Ok(json!({"revision":revision,"total":total,"meshes":meshes}))
}

#[cfg(test)]
mod tests {
    use super::glb::compile;
    use super::*;

    pub(super) fn scene() -> Value {
        json!({
            "version":1,"name":"Lattice","generator":"assembly","parameters":{},
            "camera":{"eye":[200,-200,100],"target":[0,0,0],"span":180},
            "lights":{},"exposure":0,
            "materials":{"clay":{"kind":"matte","color":"#cccccc","roughness":0.5}},
            "parts":{"base":{"shape":"box","material":"clay","position":[1,2,3],"dimensions":[8,6,4]}}
        })
    }

    #[test]
    fn malformed_profile_reports_shape_and_coordinates_even_after_adding_poles() {
        let mut input = scene();
        for (profile, problem) in [
            (json!([[1, 0], [2, 0], [2, 1]]), "collinear"),
            (json!([[1, 0], [1, 0], [2, 1]]), "repeated"),
        ] {
            input["shapes"] = json!({"rim":{"kind":"lathe","profile":profile}});
            let err = compile(&input.to_string()).unwrap_err();
            assert!(
                err.contains("shapes.rim") && err.contains(problem) && err.contains("[1.0, 0.0]"),
                "{err}"
            );
        }
    }

    #[test]
    fn bad_asset_paths_suggest_only_existing_keys() {
        let records = Names::from([("rim".into(), 42)]);
        for collection in ["assets", "shapes"] {
            let resolve = |key| part_asset("wheel", key, collection, &records);
            assert_eq!(resolve(Some("rim")), Ok(&42));
            let path = format!("{collection}.rim");
            assert_eq!(
                resolve(Some(&path)).unwrap_err(),
                format!(r#"parts.wheel.asset: use "rim" instead of "{path}""#)
            );
            for key in [None, Some("unknown"), Some("other.rim")] {
                assert_eq!(
                    resolve(key).unwrap_err(),
                    format!("parts.wheel.asset must be a key in {collection}")
                );
            }
        }
    }

    #[test]
    fn authoring_resolves_asset_paths_once_and_preserves_exact_names() {
        let mut s = scene();
        s["shapes"] = json!({"rim":{}, "shapes.rim":{}, "hub":{}, "rim.hub":{}});
        s["assets"] = json!({"rim":{}});
        s["parts"] = json!({
            "exact":{"shape":"procedural","asset":"shapes.rim"},
            "short":{"shape":"procedural","asset":"shapes.hub"},
            "nested":{"shape":"procedural","asset":"shapes.rim.hub"},
            "wrong":{"shape":"mesh","asset":"shapes.rim"},
            "missing":{"shape":"mesh","asset":"assets.unknown"},
            "twice":{"shape":"mesh","asset":"assets.assets.rim"}
        });
        s["prefabs"] = json!({"wheel":{"parts":{"hub":{"shape":"mesh","asset":"assets.rim"}}}});
        let mut expected = s.clone();
        expected["parts"]["short"]["asset"] = json!("hub");
        expected["parts"]["nested"]["asset"] = json!("rim.hub");
        expected["prefabs"]["wheel"]["parts"]["hub"]["asset"] = json!("rim");
        for _ in 0..2 {
            normalize(&mut s).unwrap();
            assert_eq!(s, expected);
        }
    }

    #[test]
    fn rounded_box_size_only_fills_missing_dimensions() {
        let mut s = scene();
        s["shapes"] = json!({"case":{"kind":"roundedBox","size":[10,12,4]},
            "implicit":{"kind":"roundedBox"}});
        s["parts"] = json!({
            "a":{"shape":"procedural","asset":"shapes.case"},
            "b":{"shape":"procedural","asset":"case","dimensions":[2,3,4]},
            "c":{"shape":"procedural","asset":"case","dimensions":null},
            "d":{"shape":"procedural","asset":"implicit"}
        });
        s["prefabs"] = json!({"pair":{"parts":{"item":{"shape":"procedural","asset":"case"}}}});
        normalize(&mut s).unwrap();
        assert_eq!(s["parts"]["a"]["dimensions"], json!([10, 12, 4]));
        assert_eq!(s["parts"]["b"]["dimensions"], json!([2, 3, 4]));
        assert!(s["parts"]["c"]["dimensions"].is_null());
        assert!(s["parts"]["d"].get("dimensions").is_none());
        assert_eq!(
            s["prefabs"]["pair"]["parts"]["item"]["dimensions"],
            json!([10, 12, 4])
        );
    }

    fn unpack(bytes: &[u8]) -> Value {
        let word = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap()) as usize;
        assert_eq!(&bytes[..4], b"glTF");
        assert_eq!(word(4), 2);
        assert_eq!(word(8), bytes.len());
        assert_eq!(&bytes[16..20], b"JSON");
        let end = 20 + word(12);
        assert_eq!(end % 4, 0);
        assert_eq!(&bytes[end + 4..end + 8], b"BIN\0");
        assert_eq!(end + 8 + word(end), bytes.len());
        let doc: Value = serde_json::from_slice(&bytes[20..end]).unwrap();
        assert_eq!(doc["buffers"][0]["byteLength"], word(end));
        for view in doc["bufferViews"].as_array().unwrap() {
            let offset = view["byteOffset"].as_u64().unwrap();
            assert_eq!(offset % 4, 0);
            assert!(offset + view["byteLength"].as_u64().unwrap() <= word(end) as u64);
        }
        doc
    }

    #[test]
    fn glass_attenuation_distance_is_optional_and_bounded_in_mm() {
        let mut s = scene();
        s["materials"]["clay"]["kind"] = json!("glass");
        let parsed = parse(&s.to_string()).unwrap();
        assert_eq!(parsed.materials["clay"].attenuation_distance, None);
        for mm in [0.001, 12.5, 1_000_000.] {
            s["materials"]["clay"]["attenuationDistance"] = json!(mm);
            let parsed = parse(&s.to_string()).unwrap();
            assert_eq!(parsed.materials["clay"].attenuation_distance, Some(mm));
        }
        for invalid in [Value::Null, json!(0), json!(0.0009), json!(1_000_001)] {
            s["materials"]["clay"]["attenuationDistance"] = invalid;
            assert!(parse(&s.to_string()).is_err(), "{s}");
        }
    }

    #[test]
    fn attenuation_distance_requires_glass() {
        let mut s = scene();
        s["materials"]["clay"]["attenuationDistance"] = json!(10);
        for kind in ["matte", "metal"] {
            s["materials"]["clay"]["kind"] = json!(kind);
            assert!(parse(&s.to_string()).is_err(), "{kind}");
        }
    }

    #[test]
    fn generator_constraints_apply_to_inline_exports() {
        let mut band: Value =
            serde_json::from_str(include_str!("../../examples/allegra.json")).unwrap();
        for parameters in [
            json!({"tableRatio":0.9}),
            json!({"innerDiameter":13}),
            json!({"radius":7}),
        ] {
            band["parameters"] = parameters;
            assert!(compile(&band.to_string()).is_err());
        }
        band["parameters"] = json!({});
        band["parts"]["shank"] =
            json!({"shape":"box","material":"metal","position":[0,0,0],"dimensions":[1,1,1]});
        assert!(compile(&band.to_string())
            .unwrap_err()
            .contains("Duplicate generated object"));
        let mut torus = scene();
        torus["generator"] = json!("torus");
        torus["materials"]["surface"] = torus["materials"]["clay"].clone();
        torus["parameters"] = json!({"radius":2,"tube":2});
        assert!(compile(&torus.to_string()).is_err());
    }

    #[test]
    fn custom_assets_validate_at_export_precision() {
        let source = include_str!("../../examples/mesh.json");
        let (bytes, instances, meshes) = compile(source).unwrap();
        assert_eq!((instances, meshes), (2, 1));
        assert_eq!(counts(source).unwrap(), (2, 16));
        let doc = unpack(&bytes);
        assert_eq!(doc["meshes"].as_array().unwrap().len(), 2);
        assert_eq!(doc["accessors"].as_array().unwrap().len(), 2);
        assert!(doc["meshes"][0]["primitives"][0]["attributes"]
            .get("NORMAL")
            .is_none());
        let mut s: Value = serde_json::from_str(source).unwrap();
        for invalid in [
            json!({"positions":[0,0,0,1,0,0,1,1,0],"indices":[0,1,3]}),
            json!({"positions":[0,0,0,1,0,0,1,1,0],"indices":[0,1,2],"normals":[1,0,0]}),
            json!({"positions":[0,0,0,1,0,0,1,1,0],"indices":[0,1,2],"normals":[1,0,0,0,0,0,0,0,1]}),
            json!({"positions":[0,0,0,1,0,0,1,1e-12,0,1,1,0],"indices":[0,1,2]}),
        ] {
            s["assets"]["unused"] = invalid;
            assert!(counts(&s.to_string()).is_err());
            assert!(compile(&s.to_string()).is_err());
        }
    }

    #[test]
    fn wide_indices_preserve_the_last_vertex() {
        let mut scene: Value =
            serde_json::from_str(include_str!("../../examples/mesh.json")).unwrap();
        let mut points = vec![0; 65536 * 3];
        points[3] = 1;
        points[65535 * 3 + 1] = 1;
        scene["assets"]["wedge"] = json!({"positions":points,"indices":[0,1,65535]});
        let (bytes, _, _) = compile(&scene.to_string()).unwrap();
        let doc = unpack(&bytes);
        let index = &doc["accessors"][1];
        assert_eq!(index["componentType"], 5125);
        assert_eq!(doc["accessors"][0]["min"], json!([-0.5, -0.5, 0.0]));
        assert_eq!(doc["accessors"][0]["max"], json!([0.5, 0.5, 0.0]));
        assert_eq!(&bytes[bytes.len() - 4..], &65535u32.to_le_bytes());
    }

    #[test]
    fn packed_boxes_share_geometry_and_preserve_rigid_parent_pose() {
        let mut s = scene();
        s["parts"]["base"]["rotation"] = json!([0, 0, 90]);
        s["parts"]["arm"] = json!({"shape":"box","parent":"base","position":[2,0,1],
            "dimensions":[1,2,3],"rotation":[90,0,0],"material":"clay"});
        s["materials"]["lens"] = json!({"kind":"glass","ior":1.7,"color":"#FFFFFF","roughness":0});
        s["parts"]["cover"] = s["parts"]["base"].clone();
        s["parts"]["cover"]["material"] = json!("lens");
        let (bytes, n, m) = compile(&s.to_string()).unwrap();
        assert_eq!((n, m), (3, 1));
        let doc = unpack(&bytes);
        assert_eq!(doc["nodes"][0]["scale"], json!([0.001, 0.001, 0.001]));
        assert_eq!(doc["nodes"][1]["name"], "arm");
        let matrix: [f64; 16] = serde_json::from_value(doc["nodes"][1]["matrix"].clone()).unwrap();
        for (x, y) in matrix.into_iter().zip([
            0., 1., 0., 0., 0., 0., 2., 0., 3., 0., 0., 0., 1., 4., 4., 1.,
        ]) {
            assert!((x - y).abs() < 1e-12);
        }
        assert_eq!(doc["meshes"].as_array().unwrap().len(), 2);
        assert_eq!(doc["accessors"].as_array().unwrap().len(), 3);
        assert_eq!(doc["accessors"][2]["count"], 36);
        let red = doc["materials"][0]["pbrMetallicRoughness"]["baseColorFactor"][0]
            .as_f64()
            .unwrap();
        assert!((red - 0.60382734).abs() < 1e-8);
        assert_eq!(
            doc["materials"][1]["extensions"]["KHR_materials_ior"]["ior"],
            1.7
        );
        assert!(doc.get("cameras").is_none());
    }

    #[test]
    fn all_triangles_face_out_and_have_unit_vertex_normals() {
        for shape in [Shape::Box, Shape::Sphere, Shape::Cylinder, Shape::Cone] {
            let g = Geometry::new(shape);
            assert!(!g.indices.is_empty());
            assert_eq!(g.positions.len(), g.normals.len());
            assert_eq!(g.indices.len() % 3, 0);
            for n in &g.normals {
                assert!((n.iter().map(|x| x * x).sum::<f32>() - 1.).abs() < 1e-6);
            }
            for t in g.indices.chunks_exact(3) {
                let [a, b, c] = [t[0], t[1], t[2]].map(|i| g.positions[i as usize]);
                let cross: [f32; 3] = std::array::from_fn(|i| {
                    let j = (i + 1) % 3;
                    let k = (i + 2) % 3;
                    (b[j] - a[j]) * (c[k] - a[k]) - (b[k] - a[k]) * (c[j] - a[j])
                });
                for v in [
                    a,
                    g.normals[t[0] as usize],
                    g.normals[t[1] as usize],
                    g.normals[t[2] as usize],
                ] {
                    assert!((0..3).map(|i| v[i] * cross[i]).sum::<f32>() > 0.);
                }
            }
        }
    }

    #[test]
    fn rejects_invalid_and_unsupported_scenes() {
        for (path, value) in [
            ("/version", json!(2)),
            ("/generator", json!("unknown")),
            ("/parameters", json!({"x":1})),
            ("/parts", json!({})),
            ("/parts/base/shape", json!("mesh")),
            ("/parts/base/shape", json!({"box":null})),
            ("/parts/base/material", json!("missing")),
            ("/parts/base/dimensions", json!([0, 1, 1])),
            ("/parts/base/position", json!([0, 0, 10001])),
            ("/camera/eye", json!([0, 0, 0])),
            ("/materials/clay/color", json!("#aé123")),
            ("/materials/clay/roughness", json!(1.1)),
        ] {
            let mut s = scene();
            *s.pointer_mut(path).unwrap() = value;
            assert!(compile(&s.to_string()).is_err(), "{s}");
        }
        for key in ["physics", "animation", "subdivision", "interchange"] {
            let mut s = scene();
            s[key] = json!({});
            assert!(compile(&s.to_string()).is_err(), "{key}");
        }
        for parent in ["base", "missing"] {
            let mut s = scene();
            s["parts"]["base"]["parent"] = json!(parent);
            assert!(compile(&s.to_string()).is_err());
        }
        let duplicate = scene().to_string().replace(
            "\"base\":",
            &format!("\"base\":{},\"base\":", scene()["parts"]["base"]),
        );
        assert!(compile(&duplicate).is_err());
    }
}
