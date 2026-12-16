//! Static assembly export, equivalent to compiling without a shot.
mod asset;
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
                if name.len() > 64
                    || !name.starts_with(|c: char| c.is_ascii_alphabetic())
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                    || matches!(
                        name.as_str(),
                        "constructor"
                            | "hasOwnProperty"
                            | "isPrototypeOf"
                            | "propertyIsEnumerable"
                            | "toLocaleString"
                            | "toString"
                            | "valueOf"
                    )
                    || out.contains_key(&name)
                {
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
    #[serde(deserialize_with = "records")]
    parts: Names<Part>,
    camera: Object<Camera>,
    #[serde(deserialize_with = "records")]
    lights: Names<Light>,
    exposure: f64,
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
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(try_from = "String")]
enum Shape {
    Box,
    Sphere,
    Cylinder,
    Cone,
    Mesh,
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
            _ => Err(format!("unsupported shape: {value}")),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Part {
    shape: Shape,
    #[serde(default, deserialize_with = "present")]
    asset: Option<String>,
    material: String,
    position: Vector,
    dimensions: Vector,
    #[serde(default)]
    rotation: Vector,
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

impl Scene {
    fn validate(&self) -> Result<(), String> {
        if self.version != 1 || self.generator != "assembly" || !self.parameters.is_empty() {
            return Err("expected version 1 assembly with empty parameters".into());
        }
        if !(1..=80).contains(&self.name.trim().encode_utf16().count()) || self.parts.is_empty() {
            return Err("assembly requires a name and at least one part".into());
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
        for (name, l) in &self.lights {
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
        for (name, m) in &self.materials {
            color(&m.color)?;
            if !matches!(m.kind.as_str(), "metal" | "matte" | "glass")
                || !(0.0..=1.).contains(&m.roughness)
                || !(1.0..=5.).contains(&m.ior.unwrap_or(1.5))
                || (m.ior.is_some() && m.kind != "glass")
            {
                return Err(format!("invalid material: {name}"));
            }
        }
        for (name, p) in &self.parts {
            if p.shape == Shape::Mesh {
                if !p
                    .asset
                    .as_ref()
                    .is_some_and(|key| self.assets.contains_key(key))
                {
                    return Err(format!("Missing mesh asset for {name}"));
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

impl Pose {
    fn local(part: &Part) -> Self {
        let [(sx, cx), (sy, cy), (sz, cz)] = part.rotation.map(|a| a.to_radians().sin_cos());
        Self {
            axes: [
                [cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz],
                [-cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz],
                [sy, -sx * cy, cx * cy],
            ],
            origin: part.position,
        }
    }

    fn compose(self, child: Self) -> Self {
        let rotate = |v: Vector| {
            std::array::from_fn(|i| {
                self.axes[0][i] * v[0] + self.axes[1][i] * v[1] + self.axes[2][i] * v[2]
            })
        };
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
            Shape::Mesh => unreachable!("custom meshes use source geometry"),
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
        for axis in 0..3 {
            for sign in [-1., 1.] {
                let mut n = [0.; 3];
                n[axis] = sign;
                let i = self.positions.len() as u32;
                for (a, b) in [(-1., -1.), (1., -1.), (1., 1.), (-1., 1.)] {
                    let mut p = n;
                    p[(axis + 1) % 3] = a;
                    p[(axis + 2) % 3] = b * sign;
                    self.vertex(p.map(|x| x * 0.5), n);
                }
                self.indices.extend([i, i + 1, i + 2, i, i + 2, i + 3]);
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

#[derive(Default)]
struct Buffer {
    data: Vec<u8>,
    views: Vec<Value>,
    accessors: Vec<Value>,
}

impl Buffer {
    fn stream(&mut self, start: usize, count: usize, index: bool) -> usize {
        let id = self.views.len();
        self.views.push(
            json!({"buffer":0,"byteOffset":start,"byteLength":self.data.len()-start,
            "target":if index {34963} else {34962}}),
        );
        self.accessors.push(json!({"bufferView":id,"count":count,
            "componentType":if index {5123} else {5126},"type":if index {"SCALAR"} else {"VEC3"}}));
        self.data.resize(self.data.len().next_multiple_of(4), 0);
        id
    }

    fn vectors(&mut self, values: &[[f32; 3]]) -> usize {
        let start = self.data.len();
        for x in values.iter().flatten() {
            self.data.extend(x.to_le_bytes());
        }
        self.stream(start, values.len(), false)
    }

    fn geometry(&mut self, g: &Geometry) -> Value {
        let position = self.vectors(&g.positions);
        let mut min = [f32::INFINITY; 3];
        let mut max = [f32::NEG_INFINITY; 3];
        for v in &g.positions {
            for k in 0..3 {
                min[k] = min[k].min(v[k]);
                max[k] = max[k].max(v[k]);
            }
        }
        self.accessors[position]["min"] = json!(min);
        self.accessors[position]["max"] = json!(max);
        let mut attributes = json!({"POSITION":position});
        if !g.normals.is_empty() {
            attributes["NORMAL"] = json!(self.vectors(&g.normals))
        }
        let start = self.data.len();
        let wide = g.positions.len() > u16::MAX as usize;
        for &i in &g.indices {
            if wide {
                self.data.extend(i.to_le_bytes())
            } else {
                self.data.extend((i as u16).to_le_bytes())
            }
        }
        let indices = self.stream(start, g.indices.len(), true);
        if wide {
            self.accessors[indices]["componentType"] = json!(5125)
        }
        json!({"attributes":attributes,"indices":indices,"mode":4})
    }

    fn pack(self, mut doc: Value) -> Result<Vec<u8>, String> {
        doc["buffers"] = json!([{"byteLength":self.data.len()}]);
        doc["bufferViews"] = Value::Array(self.views);
        doc["accessors"] = Value::Array(self.accessors);
        let mut bytes = Vec::from(*b"glTF");
        bytes.extend(2u32.to_le_bytes());
        bytes.resize(16, 0); // Fill total and JSON chunk lengths after serialization.
        bytes.extend(b"JSON");
        serde_json::to_writer(&mut bytes, &doc).map_err(|e| e.to_string())?;
        bytes.resize(bytes.len().next_multiple_of(4), b' ');
        let total =
            u32::try_from(bytes.len() + 8 + self.data.len()).map_err(|_| "GLB too large")?;
        let size = bytes.len() as u32 - 20;
        bytes[8..12].copy_from_slice(&total.to_le_bytes());
        bytes[12..16].copy_from_slice(&size.to_le_bytes());
        bytes.extend((self.data.len() as u32).to_le_bytes());
        bytes.extend(b"BIN\0");
        bytes.extend(self.data);
        Ok(bytes)
    }
}

type Key<'a> = (Shape, Option<&'a str>);
impl Part {
    fn key(&self) -> Key<'_> {
        (self.shape, self.asset.as_deref())
    }
}

fn parse(source: &str) -> Result<Scene, String> {
    let Object(scene): Object<Scene> = serde_json::from_str(source).map_err(|e| e.to_string())?;
    scene.validate()?;
    Ok(scene)
}

// Validate unused assets too, so a later edit cannot activate invalid geometry.
fn geometry_map(scene: &Scene) -> Result<BTreeMap<Key<'_>, Geometry>, String> {
    let mut result = BTreeMap::new();
    for (name, asset) in &scene.assets {
        result.insert(
            (Shape::Mesh, Some(name.as_str())),
            asset.geometry().map_err(|e| format!("Asset {name}: {e}"))?,
        );
    }
    for part in scene.parts.values() {
        result
            .entry(part.key())
            .or_insert_with(|| Geometry::new(part.shape));
    }
    Ok(result)
}

pub fn counts(source: &str) -> Result<(usize, usize), String> {
    let scene = parse(source)?;
    let geometry = geometry_map(&scene)?;
    let mut poses = BTreeMap::new();
    let mut triangles = 0;
    for (name, part) in &scene.parts {
        world_pose(name, &scene.parts, &mut poses)?;
        triangles += geometry[&part.key()].indices.len() / 3;
    }
    Ok((scene.parts.len(), triangles))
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

pub fn compile(source: &str) -> Result<(Vec<u8>, usize, usize), String> {
    if source.len() > 32_000_000 {
        return Err("scene source too large".into());
    }
    let scene = parse(source)?;
    let geometry = geometry_map(&scene)?;
    let title = scene.name.trim();
    let mut buffer = Buffer::default();
    let mut geometries = BTreeMap::new();
    let mut variants = BTreeMap::new();
    let mut surfaces = BTreeMap::new();
    let mut materials = Vec::new();
    let mut meshes = Vec::new();
    let mut poses = BTreeMap::new();
    let mut glass = false;
    let mut nodes = Vec::with_capacity(scene.parts.len() + 1);
    let q = std::f64::consts::FRAC_1_SQRT_2;
    nodes.push(
        json!({"name":title,"scale":[0.001,0.001,0.001],"rotation":[-q,0,0,q],
        "children":(1..=scene.parts.len()).collect::<Vec<_>>()}),
    );
    for (name, part) in &scene.parts {
        let pose = world_pose(name, &scene.parts, &mut poses)?;
        let key = (part.key(), part.material.as_str());
        let mesh = if let Some(&index) = variants.get(&key) {
            index
        } else {
            let material = if let Some(&id) = surfaces.get(&part.material) {
                id
            } else {
                let m = &scene.materials[&part.material];
                let mut surface = json!({"name":part.material,"pbrMetallicRoughness":{
                    "baseColorFactor":color(&m.color)?,"roughnessFactor":m.roughness,
                    "metallicFactor":u8::from(m.kind=="metal")}});
                if m.kind == "glass" {
                    glass = true;
                    surface["extensions"] = json!({"KHR_materials_transmission":{"transmissionFactor":1},
                        "KHR_materials_ior":{"ior":m.ior.unwrap_or(1.5)}});
                }
                let id = materials.len();
                surfaces.insert(&part.material, id);
                materials.push(surface);
                id
            };
            let mut primitive = geometries
                .entry(part.key())
                .or_insert_with(|| buffer.geometry(&geometry[&part.key()]))
                .clone();
            primitive["material"] = json!(material);
            let index = meshes.len();
            variants.insert(key, index);
            meshes.push(json!({"primitives":[primitive]}));
            index
        };
        nodes.push(json!({"name":name,"mesh":mesh,"matrix":pose.matrix(part.dimensions)}));
    }
    let mut doc = json!({"asset":{"version":"2.0","generator":"Agentic3D"},"scene":0,
        "scenes":[{"name":title,"nodes":[0]}]});
    doc["nodes"] = Value::Array(nodes);
    doc["meshes"] = Value::Array(meshes);
    doc["materials"] = Value::Array(materials);
    if glass {
        doc["extensionsUsed"] = json!(["KHR_materials_transmission", "KHR_materials_ior"]);
    }
    Ok((buffer.pack(doc)?, scene.parts.len(), geometries.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scene() -> Value {
        json!({
            "version":1,"name":"Lattice","generator":"assembly","parameters":{},
            "camera":{"eye":[200,-200,100],"target":[0,0,0],"span":180},
            "lights":{},"exposure":0,
            "materials":{"clay":{"kind":"matte","color":"#cccccc","roughness":0.5}},
            "parts":{"base":{"shape":"box","material":"clay","position":[1,2,3],"dimensions":[8,6,4]}}
        })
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
            ("/generator", json!("torus")),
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
        for key in ["physics", "animation", "shapes", "interchange"] {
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
