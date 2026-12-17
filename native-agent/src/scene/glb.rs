mod detail;
mod motion;
pub mod product;
pub mod review;
use super::{color, evaluate, parse, Geometry};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    hash::{DefaultHasher, Hasher},
};
#[derive(Default)]
struct Buffer {
    data: Vec<u8>,
    // (index stream, element count, byte hash) -> (offset, accessor).
    streams: BTreeMap<(bool, usize, u64), (usize, usize)>,
    views: Vec<Value>,
    accessors: Vec<Value>,
}

impl Buffer {
    fn stream(&mut self, start: usize, count: usize, index: bool) -> usize {
        let bytes = &self.data[start..];
        let mut hash = DefaultHasher::new();
        hash.write(bytes);
        let key = (index, count, hash.finish());
        if let Some(&(offset, id)) = self.streams.get(&key) {
            // Compare the unpadded bytes. Length and count distinguish u16 and u32.
            if self.views[id]["byteLength"] == bytes.len()
                && self.data[offset..offset + bytes.len()] == *bytes
            {
                self.data.truncate(start);
                return id;
            }
        }
        let id = self.views.len();
        self.streams.insert(key, (start, id));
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

#[cfg(test)]
pub fn compile(source: &str) -> Result<(Vec<u8>, usize, usize), String> {
    let out = export(source, None, None)?;
    Ok((out.bytes, out.instances, out.meshes))
}

pub enum Motion {
    Authored(u32),
    Physics(u64, Option<super::physics::control::Recording>),
}

impl Motion {
    pub fn authored(value: &Value) -> Result<Self, String> {
        let options = value
            .as_object()
            .filter(|m| m.keys().all(|k| k == "fps"))
            .ok_or("Expected authored motion with optional fps")?;
        let fps = match options.get("fps") {
            Some(n) => n
                .as_u64()
                .filter(|n| (1..=240).contains(n))
                .ok_or("Invalid fps")? as u32,
            None => 30,
        };
        Ok(Self::Authored(fps))
    }
}

pub struct Export {
    pub bytes: Vec<u8>,
    pub instances: usize,
    pub meshes: usize,
    pub product: Option<Value>,
}

pub fn export(
    source: &str,
    playback: Option<Motion>,
    product: Option<&Value>,
) -> Result<Export, String> {
    if source.len() > 32_000_000 {
        return Err("scene source too large".into());
    }
    let scene = parse(source)?;
    let frame = evaluate(&scene, None)?;
    export_frame(&scene, &frame, playback, product)
}

pub(super) fn export_frame(
    scene: &super::Scene,
    frame: &super::Frame<'_>,
    playback: Option<Motion>,
    product: Option<&Value>,
) -> Result<Export, String> {
    if playback.is_some() && product.is_some() {
        return Err("Choose product or motion".into());
    }
    let title = scene.name.trim();
    let mut buffer = Buffer::default();
    let mut geometries = BTreeMap::new();
    let mut variants = BTreeMap::new();
    let mut surfaces = BTreeMap::new();
    let mut materials = Vec::new();
    let mut meshes = Vec::new();

    let mut glass = false;
    let mut volume = false;
    let mut nodes = Vec::with_capacity(frame.instances.len() + 1);
    let q = std::f64::consts::FRAC_1_SQRT_2;
    // The tracer needs authored order. Keep generated geometry first and
    // order named parts canonically for reproducible standalone GLBs.
    let mut ordered: Vec<_> = frame.instances.iter().collect();
    let generated = ordered.len() - scene.parts.len();
    ordered[generated..].sort_unstable_by(|a, b| a.name.cmp(&b.name));
    let product = product
        .map(|p| product::Product::select(frame, &mut ordered, p))
        .transpose()?;
    let unit = product.as_ref().map_or(0.001, |p| p.unit);
    let instances = ordered.len();
    nodes.push(
        json!({"name":title,"scale":[unit,unit,unit],"rotation":[-q,0,0,q],
        "children":(1..=instances).collect::<Vec<_>>()}),
    );
    for part in ordered {
        let name = &part.name;
        let pose = &part.pose;
        let key = (part.mesh, part.material);
        let mesh = if let Some(&index) = variants.get(&key) {
            index
        } else {
            let material = if let Some(&id) = surfaces.get(part.material) {
                id
            } else {
                let m = &scene.materials[part.material];
                let mut surface = json!({"name":part.material,"pbrMetallicRoughness":{
                    "baseColorFactor":color(&m.color)?,"roughnessFactor":m.roughness,
                    "metallicFactor":u8::from(m.kind=="metal")}});
                if m.kind == "glass" {
                    glass = true;
                    surface["extensions"] = json!({"KHR_materials_transmission":{"transmissionFactor":1},
                        "KHR_materials_ior":{"ior":m.ior.unwrap_or(1.5)}});
                    if let Some(mm) = m.attenuation_distance {
                        volume = true;
                        // Volume absorption owns the tint. A white boundary avoids
                        // applying it twice. Thickness is in local mesh units.
                        let color = surface["pbrMetallicRoughness"]["baseColorFactor"].take();
                        surface["pbrMetallicRoughness"]["baseColorFactor"] = json!([1, 1, 1, 1]);
                        surface["extensions"]["KHR_materials_volume"] = json!({
                            "thicknessFactor":1,"attenuationColor":[color[0],color[1],color[2]],
                            "attenuationDistance":mm*unit});
                    }
                }
                let id = materials.len();
                surfaces.insert(part.material, id);
                materials.push(surface);
                id
            };
            let mut primitive = geometries
                .entry(part.mesh)
                .or_insert_with(|| {
                    let geometry = product
                        .as_ref()
                        .and_then(|p| p.reduced.get(&part.mesh))
                        .unwrap_or_else(|| &frame.meshes[&part.mesh]);
                    buffer.geometry(geometry)
                })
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
    if let Some(playback) = playback {
        motion::encode(scene, playback, &mut nodes, &mut buffer, &mut doc)?;
    }
    let product = product.map(|mut p| {
        p.animate(&mut nodes, &mut buffer, &mut doc);
        p.report["meshes"] = json!(geometries.len());
        p.report
    });
    doc["nodes"] = Value::Array(nodes);
    doc["meshes"] = Value::Array(meshes);
    doc["materials"] = Value::Array(materials);
    if glass {
        doc["extensionsUsed"] = json!(["KHR_materials_transmission", "KHR_materials_ior"]);
        if volume {
            doc["extensionsUsed"]
                .as_array_mut()
                .unwrap()
                .push(json!("KHR_materials_volume"));
        }
    }
    Ok(Export {
        bytes: buffer.pack(doc)?,
        instances,
        meshes: geometries.len(),
        product,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_stream_sharing_respects_data_and_index_width() {
        let mut buffer = Buffer::default();
        let mut mesh = Geometry {
            positions: vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]],
            normals: vec![[0., 0., 1.]; 3],
            indices: vec![0, 1, 2],
        };
        let a = buffer.geometry(&mesh);
        let size = buffer.data.len();
        assert_eq!(a, buffer.geometry(&mesh));
        assert_eq!(size, buffer.data.len());
        mesh.positions[1][0] = 2.;
        let b = buffer.geometry(&mesh);
        assert_ne!(a["attributes"]["POSITION"], b["attributes"]["POSITION"]);
        assert_eq!(a["attributes"]["NORMAL"], b["attributes"]["NORMAL"]);
        assert_eq!(a["indices"], b["indices"]);
        mesh.positions.resize(65536, [0.; 3]);
        mesh.normals.clear();
        let c = buffer.geometry(&mesh);
        assert_ne!(a["indices"], c["indices"]);
    }
}
