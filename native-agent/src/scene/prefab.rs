//! Expand only the runtime scene. Saved scenes retain their definitions and placements.
use super::{
    coordinates, physics, records, world_pose, Names, Object, Part, Pose, Scene, Shape, Vector,
};

use serde::{
    de::{self, MapAccess, Visitor},
    Deserialize, Deserializer,
};
use serde_json::{json, Value};
use std::{fmt, marker::PhantomData};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Definition {
    #[serde(deserialize_with = "records")]
    parts: Names<Part>,
    #[serde(default, deserialize_with = "records")]
    bodies: Names<Body>,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(transparent)]
struct Body(#[serde(deserialize_with = "unique")] Names<Value>);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Placement {
    prefab: String,
    pub(super) position: Vector,
    #[serde(default)]
    rotation: Vector,
    #[serde(default, deserialize_with = "unique")]
    materials: Names<String>,
}

// Unlike records(), field values and material IDs need not be objects.
fn unique<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Names<T>, D::Error> {
    struct Fields<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Fields<T> {
        type Value = Names<T>;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("unique fields")
        }
        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
            let mut fields = Names::new();
            while let Some((key, value)) = map.next_entry::<String, T>()? {
                if fields.insert(key.clone(), value).is_some() {
                    return Err(de::Error::custom(format!("duplicate field {key}")));
                }
            }
            Ok(fields)
        }
    }
    d.deserialize_map(Fields(PhantomData))
}

fn object_id(prefix: &str, local: &str) -> Result<String, String> {
    let id = format!("{prefix}_{local}");
    if id.len() > 64 {
        return Err(format!("Prefab object ID exceeds 64 characters: {id}"));
    }
    Ok(id)
}

// Invert Pose::from_xyz on the composed basis. At either Y pole only
// the combined X/Z rotation is observable, so choose Z = 0.
pub(super) fn angles([x, y, z]: [Vector; 3]) -> Vector {
    let cy = x[0].hypot(y[0]);
    let (rx, rz) = if cy > 1e-12 {
        ((-z[1]).atan2(z[2]), (-y[0]).atan2(x[0]))
    } else {
        (y[2].atan2(y[1]), 0.)
    };
    [rx, z[0].atan2(cy), rz].map(f64::to_degrees)
}

pub(super) fn expand(
    scene: &mut Scene,
    source: Option<&str>,
    mut placed_root: impl FnMut(&str, &str),
) -> Result<(), String> {
    if scene.prefabs.is_empty() && scene.instances.is_empty() {
        return Ok(());
    }
    let definitions = std::mem::take(&mut scene.prefabs);
    for (name, def) in &definitions {
        if !(1..=512).contains(&def.parts.len()) {
            return Err(format!("Expected 1–512 parts in prefab {name}"));
        }
        let mut poses = std::collections::BTreeMap::new();
        for (local, part) in &def.parts {
            if !coordinates(part.position) || !coordinates(part.rotation) {
                return Err(format!("Invalid transform in prefab {name}.{local}"));
            }
            world_pose(local, &def.parts, &mut poses).map_err(|e| format!("Prefab {name}: {e}"))?;
        }
        // Check the native body schema even for definitions without placements.
        if !def.bodies.is_empty() {
            serde_json::from_value::<physics::Config>(
                json!({"backend":"native","bodies":def.bodies}),
            )
            .map_err(|e| format!("Prefab {name}: {e}"))?;
        }
        for local in def.bodies.keys() {
            if !def.parts.contains_key(local) {
                return Err(format!("Unknown prefab body {name}.{local}"));
            }
        }
    }

    let static_assembly =
        scene.generator == "assembly" && scene.physics.is_none() && scene.animation.is_none();
    let shared = scene
        .parts
        .values()
        .filter(|p| p.parent.is_none() && !matches!(p.shape, Shape::Mesh | Shape::Procedural))
        .count();
    let limit = if static_assembly {
        (512 + shared).min(2048)
    } else {
        512
    };
    let mut bodies = Names::new();
    for (prefix, placement) in std::mem::take(&mut scene.instances) {
        let def = definitions
            .get(&placement.prefab)
            .ok_or_else(|| format!("Unknown prefab {} for {prefix}", placement.prefab))?;
        if scene.parts.len() + def.parts.len() > limit {
            return Err(format!("Limit of {limit} parts exceeded"));
        }
        if !coordinates(placement.position) || !coordinates(placement.rotation) {
            return Err(format!("Invalid placement {prefix}"));
        }
        for local in placement.materials.keys() {
            if !def.parts.contains_key(local) {
                return Err(format!("Unknown material override part {local}"));
            }
        }
        let pose = Pose::from_xyz(placement.position, placement.rotation);
        for (local, template) in &def.parts {
            let name = object_id(&prefix, local)?;
            if scene.parts.contains_key(&name) {
                return Err(format!("Duplicate object {name}"));
            }
            let mut part = template.clone();
            if let Some(parent) = &template.parent {
                part.parent = Some(object_id(&prefix, parent)?);
            } else {
                placed_root(&prefix, &name);
                let placed = pose.compose(Pose::local(template));
                part.position = placed.origin;
                if placement.rotation != [0.; 3] {
                    part.rotation = angles(placed.axes);
                }
            }
            if let Some(material) = placement.materials.get(local) {
                part.material.clone_from(material);
            }
            scene.parts.insert(name.clone(), part);
            if let Some(body) = def.bodies.get(local) {
                bodies.insert(name, body);
            }
        }
    }

    // Reuse the native physics decoder for placed bodies, including rejection
    // of unsupported collider fields. Velocities stay in world coordinates.
    if !bodies.is_empty() {
        if scene.physics.is_none() {
            return Err("Prefab bodies require scene.physics with a bodies map".into());
        }
        #[derive(Deserialize)]
        struct Source {
            physics: Value,
        }
        let Source { mut physics } =
            serde_json::from_str(source.ok_or("Missing prefab physics source")?)
                .map_err(|e| e.to_string())?;
        let map = physics["bodies"]
            .as_object_mut()
            .ok_or("Expected physics bodies")?;
        for (name, body) in bodies {
            if map.contains_key(&name) {
                return Err(format!("Duplicate physics body {name}"));
            }
            map.insert(name, serde_json::to_value(body).map_err(|e| e.to_string())?);
        }
        scene.physics = Some(
            serde_json::from_value::<Object<physics::Config>>(physics)
                .map_err(|e| e.to_string())?,
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests;
