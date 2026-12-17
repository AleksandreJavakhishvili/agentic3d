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

pub(crate) fn normalize(scene: &mut Value) -> Result<(), String> {
    let parameters = defaults(scene["generator"].as_str().ok_or("Missing generator")?)?;
    let fields = scene["parameters"]
        .as_object_mut()
        .ok_or("Expected parameters object")?;
    for &(key, value) in parameters {
        fields.entry(key).or_insert(json!(value));
    }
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
    json!({"assembly":schema(&[],&[]),"eternity-band":schema(&BAND,&kernel::BAND_LIMITS),"torus":schema(&TORUS,&kernel::TORUS_LIMITS)})
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(super) enum Profile {
    Diamond(Diamond),
    Sweep(super::asset::sweep::Sweep),
    Lathe(super::asset::lathe::Lathe),
    Extrude(super::extrude::Extrude),
    Plate(super::plate::Plate),
    #[serde(rename = "roundedBox")]
    RoundedBox(super::rounded_box::RoundedBox),
}
impl Profile {
    pub(super) fn geometry(&self) -> Result<Geometry, String> {
        match self {
            Self::Diamond(d) => d.geometry(),
            Self::Sweep(p) => p.geometry(),
            Self::Lathe(p) => p.geometry(),
            Self::Extrude(p) => p.geometry(),
            Self::Plate(p) => p.geometry(),
            Self::RoundedBox(b) => b.geometry(),
        }
    }
}
