use super::{present, Asset, Geometry, Object};
use agentic3d_geometry::loft::Layout;
use serde::Deserialize;
use serde_json::{json, Value};

fn subdivisions() -> usize {
    4
}
pub(in crate::scene) fn defaults(shape: &mut Value) {
    if let Some(fields) = shape.as_object_mut() {
        for key in ["steps", "rounding"] {
            fields.entry(key).or_insert(json!(subdivisions()));
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Section {
    z: f64,
    profile: Vec<[f64; 2]>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::scene) struct Loft {
    sections: Vec<Object<Section>>,
    #[serde(default = "subdivisions")]
    steps: usize,
    #[serde(default = "subdivisions")]
    rounding: usize,
    #[serde(default, deserialize_with = "present")]
    crease_angle: Option<f64>,
}

impl Loft {
    pub(in crate::scene) fn asset(&self) -> Result<Asset, String> {
        let width = self.sections.first().map_or(0, |s| s.0.profile.len());
        let layout = Layout::new(self.sections.len(), width, self.steps, self.rounding)
            .ok_or("Invalid loft section count, profile size, subdivisions or vertex budget")?;
        if self
            .crease_angle
            .is_some_and(|a| !(0.0..=180.).contains(&a))
        {
            return Err("Expected creaseAngle between 0 and 180 degrees".into());
        }
        let mut stations = Vec::with_capacity(self.sections.len() * (1 + 2 * width));
        for Object(section) in &self.sections {
            if section.profile.len() != width {
                return Err("Loft profiles must have matching point counts".into());
            }
            stations.push(section.z);
            stations.extend(section.profile.iter().flatten().copied());
        }
        let (positions, indices) = layout.mesh(&stations)?;
        Ok(Asset {
            positions,
            indices,
            normals: None,
            reference: None,
        })
    }
    pub(in crate::scene) fn geometry(&self) -> Result<Geometry, String> {
        let asset = self.asset()?;
        let mut mesh = asset.geometry()?;
        if let Some(angle) = self.crease_angle {
            let source: Vec<_> = asset
                .positions
                .chunks_exact(3)
                .map(|p| [p[0], p[1], p[2]])
                .collect();
            return crate::scene::crease::split(mesh, &source, asset.bounds()?.extent, angle);
        }
        crate::scene::projection::fill_normals(&mut mesh);
        Ok(mesh)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn shape() -> Value {
        json!({"sections":[{"z":-1,"profile":[[-2,-1],[2,-1],[2,1],[-2,1]]},{"z":3,"profile":[[-1,-1],[1,-1],[1,1],[-1,1]]}]})
    }
    fn generate(value: Value) -> Result<Geometry, String> {
        serde_json::from_value::<Loft>(value)
            .map_err(|e| e.to_string())?
            .geometry()
    }
    #[test]
    fn tapered_loft_has_closed_edges_and_separate_sharp_normals() {
        let mut value = shape();
        let smooth = generate(value.clone()).unwrap();
        assert_eq!(smooth.positions.len(), 82);
        assert_eq!(smooth.indices.len(), 480);
        let mut edges = std::collections::BTreeMap::new();
        for t in smooth.indices.chunks_exact(3) {
            for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                assert!(edges.insert((a, b), ()).is_none());
            }
        }
        assert!(edges.keys().all(|&(a, b)| edges.contains_key(&(b, a))));
        value["rounding"] = json!(1);
        value["steps"] = json!(1);
        let plain = generate(value.clone()).unwrap();
        assert_eq!(plain.positions[0], [-0.5, -0.5, -0.5]);
        assert_eq!(plain.positions[4], [-0.25, -0.5, 0.5]);
        value["creaseAngle"] = json!(0);
        let sharp = generate(value).unwrap();
        assert_eq!(sharp.positions.len(), sharp.indices.len());
        assert_eq!(sharp.normals.len(), sharp.positions.len());
    }
    #[test]
    fn authoring_expands_omitted_transforms_once() {
        let mut profile = shape();
        profile["kind"] = json!("loft");
        profile["rounding"] = json!(1);
        let part = json!({"shape":"procedural","asset":"hood"});
        let mut project = json!({"generator":"assembly","parameters":{},"shapes":{"hood":profile},
            "parts":{"body":part},"prefabs":{"car":{"parts":{"body":part}}}});
        crate::scene::generators::normalize(&mut project).unwrap();
        assert_eq!(project["parts"]["body"]["position"], json!([0., 0., 1.]));
        assert_eq!(project["parts"]["body"]["dimensions"], json!([4., 2., 4.]));
        assert_eq!(project["parts"], project["prefabs"]["car"]["parts"]);
        assert_eq!(project["shapes"]["hood"]["steps"], 4);
        project["parts"]["body"]["position"] = json!([8., 0., 1.]);
        crate::scene::generators::normalize(&mut project).unwrap();
        assert_eq!(project["parts"]["body"]["position"], json!([8., 0., 1.]));
    }

    #[test]
    fn malformed_profiles_fail_before_rendering() {
        for (path, bad) in [
            ("/sections/1/z", json!(-1)),
            ("/sections/1/profile", json!([[0, 0], [1, 0], [0, 1]])),
            ("/sections/0/profile/1", json!([-2, -1])),
            ("/sections/0/profile/1", json!([10001, 0])),
        ] {
            let mut value = shape();
            *value.pointer_mut(path).unwrap() = bad;
            assert!(generate(value).is_err(), "{path}");
        }
        for (key, bad) in [("steps", 17), ("rounding", 0), ("creaseAngle", 181)] {
            let mut value = shape();
            value[key] = json!(bad);
            assert!(generate(value).is_err());
        }
    }
}
