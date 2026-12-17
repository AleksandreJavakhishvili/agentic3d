use crate::scene::Frame;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(super) fn measure(
    frame: &Frame<'_>,
    contacts: &BTreeMap<String, bool>,
    height: f64,
    tolerance: f64,
    load: [f64; 2],
) -> Result<Value, String> {
    let mut mesh_ids = BTreeMap::new();
    let mut instances = Vec::new();
    let mut corners = 0;
    let mut size = 8;
    for part in &frame.instances {
        if contacts.get(part.name.as_ref()) != Some(&true) {
            continue;
        }
        let mesh = &frame.meshes[&part.mesh];
        corners += mesh.indices.len();
        if corners > 1_500_000 {
            return Err("Support check exceeds 500000 triangles".into());
        }
        if mesh_ids.insert(part.mesh, 0).is_none() {
            size += 2 + 3 * mesh.positions.len() + mesh.indices.len();
        }
        instances.push(part);
    }

    // Request a load margin with no polygon coordinates.
    let mut packet = Vec::with_capacity(size + 18 * instances.len());
    packet.extend([height, tolerance, 1., load[0], load[1], 0.]);
    packet.extend([mesh_ids.len() as f64, instances.len() as f64]);
    for (id, (key, slot)) in mesh_ids.iter_mut().enumerate() {
        *slot = id;
        let mesh = &frame.meshes[key];
        packet.extend([(3 * mesh.positions.len()) as f64, mesh.indices.len() as f64]);
        packet.extend(mesh.positions.iter().flatten().copied().map(f64::from));
        packet.extend(mesh.indices.iter().copied().map(f64::from));
    }
    for part in instances {
        packet.extend([mesh_ids[&part.mesh] as f64, 1.]);
        packet.extend(part.pose.matrix(part.dimensions));
    }

    if agentic3d_rigid::support_v1(&mut packet) != 0 {
        return Err("Invalid support geometry".into());
    }
    let vertices = packet[0] as usize;
    let mut result = json!({
        "loadXY": load,
        "areaMm2": packet[1],
        "vertices": vertices,
        "marginMm": (vertices >= 3).then_some(packet[2]),
    });
    if vertices >= 3 {
        result["limitingEdgeXY"] = json!([[packet[3], packet[4]], [packet[5], packet[6]]]);
    }
    Ok(result)
}
