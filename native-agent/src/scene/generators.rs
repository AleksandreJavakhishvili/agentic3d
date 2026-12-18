use super::{asset::Asset, Geometry, Scene};
use agentic3d_geometry::{self as kernel, Mesh, Model};
use serde::Deserialize;
use serde_json::{json, Value};

const BAND: [(&str, f64); 6] = [
    ("innerDiameter", 16.5),
    ("bandWidth", 2.46),
    ("tableRatio", 0.57),
    ("crownAngle", 34.5),
    ("pavilionAngle", 40.75),
    ("beadRadius", 0.24),
];
const TORUS: [(&str, f64); 2] = [("radius", 7.), ("tube", 2.5)];
const CUTS: [&str; 6] = ["round", "oval", "pear", "cushion", "princess", "emerald"];

fn defaults(generator: &str) -> Result<&'static [(&'static str, f64)], String> {
    match generator {
        "assembly" => Ok(&[]),
        "torus" => Ok(&TORUS),
        "eternity-band" => Ok(&BAND),
        _ => Err(format!("Unknown generator {generator}")),
    }
}

// Resolve authoring shorthand before wrap expansion and persistence. Keep the
// stored key stable even if a later revision adds a literal dotted name.
fn resolve_assets(scene: &mut Value) {
    let resolve = |parts: &mut Value, source: &Value| {
        let Some(parts) = parts.as_object_mut() else {
            return;
        };
        for part in parts.values_mut() {
            let collection = match part["shape"].as_str() {
                Some("procedural") => "shapes",
                Some("mesh") => "assets",
                _ => continue,
            };
            let Some(key) = part["asset"].as_str() else {
                continue;
            };
            let records = &source[collection];
            if records.get(key).is_none() {
                if let Some(short) =
                    super::unqualify(key, collection).filter(|s| records.get(*s).is_some())
                {
                    part["asset"] = json!(short);
                }
            }
            // Only a rounded box has a physical size matching its part bounds.
            // Never duplicate an unvalidated buffer across many instances.
            if collection == "shapes" && part.get("dimensions").is_none() {
                let shape = &records[part["asset"].as_str().unwrap()];
                if shape["kind"] == "roundedBox" {
                    if let Some(size) = shape["size"]
                        .as_array()
                        .filter(|v| v.len() == 3 && v.iter().all(Value::is_number))
                    {
                        part["dimensions"] = Value::Array(size.clone());
                    }
                }
            }
        }
    };
    for field in ["parts", "prefabs"] {
        let Some(value) = scene.get_mut(field) else {
            continue;
        };
        let mut entries = value.take();
        if field == "parts" {
            resolve(&mut entries, scene);
        } else if let Some(definitions) = entries.as_object_mut() {
            for definition in definitions.values_mut() {
                if let Some(parts) = definition.get_mut("parts") {
                    resolve(parts, scene);
                }
            }
        }
        scene[field] = entries;
    }
}

pub(crate) fn normalize(scene: &mut Value) -> Result<(), String> {
    let parameters = defaults(scene["generator"].as_str().ok_or("Missing generator")?)?;
    let fields = scene["parameters"]
        .as_object_mut()
        .ok_or("Expected parameters object")?;
    for &(key, value) in parameters {
        fields.entry(key).or_insert(json!(value));
    }
    resolve_assets(scene);
    if let Some(shapes) = scene.get_mut("shapes").and_then(Value::as_object_mut) {
        for shape in shapes.values_mut() {
            if shape["kind"] == "sweep" {
                shape
                    .as_object_mut()
                    .unwrap()
                    .entry("segments")
                    .or_insert(json!(super::asset::sweep::segments()));
            } else if shape["kind"] == "lathe" {
                shape
                    .as_object_mut()
                    .unwrap()
                    .entry("segments")
                    .or_insert(json!(super::asset::lathe::segments()));
            } else if shape["kind"] == "loft" {
                super::asset::loft::defaults(shape);
            } else if shape["kind"] == "heightfield" {
                shape
                    .as_object_mut()
                    .unwrap()
                    .entry("diagonal")
                    .or_insert(json!("rising"));
            } else if shape["kind"] == "extrude" {
                super::extrude::defaults(shape);
            } else if shape["kind"] == "plate" {
                super::plate::defaults(shape);
            } else if shape["kind"] == "roundedBox" {
                super::rounded_box::defaults(shape);
            } else if shape["kind"] == "diamond" {
                let obj = shape.as_object_mut().unwrap();
                obj.entry("cut").or_insert(json!("round"));
                for &(key, value) in &BAND[2..5] {
                    obj.entry(key).or_insert(json!(value));
                }
            }
        }
    }
    super::rounded_box::wrap::expand(scene)?;
    procedural_placements(scene)
}

// Expand omitted transforms into ordinary project fields at the authoring
// boundary. A slice always uses the full sweep's bounds, including caps.
fn procedural_placements(scene: &mut Value) -> Result<(), String> {
    fn pending(part: &Value) -> Option<&str> {
        if part["shape"] == "procedural"
            && part.get("position").is_none()
            && part.get("dimensions").is_none()
        {
            part["asset"].as_str()
        } else {
            None
        }
    }
    let Some(shapes) = scene.get("shapes").and_then(Value::as_object) else {
        return Ok(());
    };
    let mut placements = std::collections::BTreeMap::new();
    let prefabs = scene
        .get("prefabs")
        .and_then(Value::as_object)
        .into_iter()
        .flat_map(|defs| defs.values());
    for owner in std::iter::once(&*scene).chain(prefabs) {
        let Some(parts) = owner["parts"].as_object() else {
            continue;
        };
        for asset in parts.values().filter_map(pending) {
            if placements.contains_key(asset) {
                continue;
            }
            if let Some(value) = shapes
                .get(asset)
                .filter(|v| v["kind"] == "sweep" || v["kind"] == "loft")
            {
                let source = match Profile::deserialize(value).map_err(|e| e.to_string())? {
                    Profile::Sweep(s) => s.asset()?,
                    Profile::Loft(s) => s.asset()?,
                    _ => continue,
                };
                placements.insert(asset.to_owned(), source.placement()?);
            }
        }
    }
    if placements.is_empty() {
        return Ok(());
    }
    let apply = |owner: &mut Value| {
        let Some(parts) = owner.get_mut("parts").and_then(Value::as_object_mut) else {
            return;
        };
        for part in parts.values_mut() {
            if let Some((position, dimensions)) = pending(part).and_then(|s| placements.get(s)) {
                part["position"] = json!(position);
                part["dimensions"] = json!(dimensions);
            }
        }
    };
    apply(scene);
    if let Some(defs) = scene.get_mut("prefabs").and_then(Value::as_object_mut) {
        defs.values_mut().for_each(apply);
    }
    Ok(())
}

pub(super) fn generate(scene: &Scene) -> Result<Option<Model>, String> {
    let fields = defaults(&scene.generator)?;
    for key in scene.parameters.keys() {
        if !fields.iter().any(|(name, _)| name == key) {
            return Err(format!("Unknown generator parameter {key}"));
        }
    }
    let get = |i: usize| {
        let (key, default) = fields[i];
        scene.parameters.get(key).copied().unwrap_or(default)
    };
    Ok(match scene.generator.as_str() {
        "eternity-band" => Some(kernel::ring(std::array::from_fn(get))?),
        "torus" => Some(kernel::torus(get(0), get(1))?),
        _ => None,
    })
}
impl From<Mesh> for Geometry {
    fn from(mesh: Mesh) -> Self {
        Self {
            positions: mesh.positions,
            normals: mesh.normals,
            indices: mesh.indices,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Diamond {
    #[serde(default, deserialize_with = "super::present")]
    cut: Option<String>,
    #[serde(default, deserialize_with = "super::present")]
    table_ratio: Option<f64>,
    #[serde(default, deserialize_with = "super::present")]
    crown_angle: Option<f64>,
    #[serde(default, deserialize_with = "super::present")]
    pavilion_angle: Option<f64>,
}
impl Diamond {
    pub(super) fn geometry(&self) -> Result<Geometry, String> {
        let kind = CUTS
            .iter()
            .position(|&name| name == self.cut.as_deref().unwrap_or("round"))
            .ok_or("Unknown diamond cut")?;
        let table = self.table_ratio.unwrap_or(BAND[2].1);
        let crown = self.crown_angle.unwrap_or(BAND[3].1);
        let pavilion = self.pavilion_angle.unwrap_or(BAND[4].1);
        if !kernel::valid_cut(table, crown, pavilion) {
            return Err("Invalid diamond parameters".into());
        }
        Asset::from(kernel::cuts::cut(kind as u32, table, crown, pavilion)).geometry()
    }
}

pub(crate) fn describe_generators() -> Value {
    fn schema(fields: &[(&str, f64)], limits: &[std::ops::RangeInclusive<f64>]) -> Value {
        let mut properties = json!({});
        for ((key, default), range) in fields.iter().zip(limits) {
            properties[*key] = json!({"type":"number","default":default,"minimum":range.start(),"maximum":range.end()});
        }
        json!({"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","properties":properties,"additionalProperties":false})
    }
    let mut assembly = schema(&[], &[]);
    assembly["description"]=json!("For a strip over a roundedBox top and shoulders, add a part {shape:wrap,parent:ID,material:ID,along:x|y,width:mm,thickness:mm,offset:mm,degrees:1..90}. Use a fresh part and shape name. Saves as a parented extrusion.");
    json!({"assembly":assembly,"eternity-band":schema(&BAND,&kernel::BAND_LIMITS),"torus":schema(&TORUS,&kernel::TORUS_LIMITS)})
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(super) enum Profile {
    Diamond(Diamond),
    Heightfield(super::asset::heightfield::Heightfield),
    Sweep(super::asset::sweep::Sweep),
    Loft(super::asset::loft::Loft),
    Lathe(super::asset::lathe::Lathe),
    Extrude(super::extrude::Extrude),
    Plate(super::plate::Plate),
    #[serde(rename = "roundedBox")]
    RoundedBox(super::rounded_box::RoundedBox),
}
impl Profile {
    pub(super) fn slice(&self, source: &Geometry, range: [usize; 2]) -> Result<Geometry, String> {
        match self {
            Self::Sweep(s) => s.slice(source, range),
            _ => Err("Expected sweep for span range".into()),
        }
    }
    pub(super) fn geometry(&self) -> Result<Geometry, String> {
        match self {
            Self::Diamond(d) => d.geometry(),
            Self::Heightfield(h) => h.geometry(),
            Self::Sweep(p) => p.geometry(),
            Self::Loft(p) => p.geometry(),
            Self::Lathe(p) => p.geometry(),
            Self::Extrude(p) => p.geometry(),
            Self::Plate(p) => p.geometry(),
            Self::RoundedBox(b) => b.geometry(),
        }
    }
}
