//! Select one bounded mesh per shared geometry, across all selected placements.
use crate::scene::{mesh_packet, Frame, Geometry, Instance, Key};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(super) struct Group<'f, 'a> {
    parts: Vec<&'f Instance<'a>>,
    low: f64,
    high: f64,
}
impl Default for Group<'_, '_> {
    fn default() -> Self {
        Self {
            parts: Vec::new(),
            low: f64::INFINITY,
            high: f64::NEG_INFINITY,
        }
    }
}
impl<'f, 'a> Group<'f, 'a> {
    pub fn add(&mut self, part: &'f Instance<'a>, low: f64, high: f64) {
        self.parts.push(part);
        self.low = self.low.min(low);
        self.high = self.high.max(high);
    }
}

pub(super) fn reduce<'a>(
    frame: &Frame<'a>,
    groups: BTreeMap<Key<'a>, Group<'_, 'a>>,
    [low, high]: [f64; 2],
    scale: f64,
    limit: f64,
    output: &mut BTreeMap<Key<'a>, Geometry>,
) -> Result<Value, String> {
    let (mut before, mut after) = (0u64, 0u64);
    let mut worst = 0f64;
    for (key, group) in groups {
        let mesh = &frame.meshes[&key];
        let copies = group.parts.len() as u64;
        before += copies * (mesh.indices.len() / 3) as u64;
        // Any placement touching a height extreme locks the complete shared mesh.
        if group.low > low + 1e-9 && group.high < high - 1e-9 {
            if let Some((geometry, error)) = candidate(mesh, &group.parts, scale, limit)? {
                output.insert(key, geometry);
                worst = worst.max(error);
            }
        }
        after += copies * (output.get(&key).unwrap_or(mesh).indices.len() / 3) as u64;
    }
    Ok(
        json!({"sourceTriangles":before,"triangles":after,"reducedMeshes":output.len(),"worstDeviationMm":worst}),
    )
}

fn candidate(
    mesh: &Geometry,
    parts: &[&Instance<'_>],
    scale: f64,
    limit: f64,
) -> Result<Option<(Geometry, f64)>, String> {
    let vertices = mesh.positions.len();
    if vertices < 18 || mesh.normals.len() != vertices || mesh.indices.len() > 6 * vertices {
        return Ok(None);
    }
    let mut packet =
        Vec::with_capacity(5 + 3 * vertices + mesh_packet::size(mesh) + 18 * parts.len());
    packet.extend([limit, scale, (3 * vertices) as f64, 1., parts.len() as f64]);
    packet.extend(mesh.normals.iter().flatten().copied().map(f64::from));
    mesh_packet::append_mesh(&mut packet, mesh);
    for part in parts {
        mesh_packet::append_instance(&mut packet, 0, part);
    }
    if agentic3d_rigid::grid_lod_v1(&mut packet) != 0 {
        return Err(format!("Invalid mesh grid {}", parts[0].name));
    }
    let n = packet[0] as usize;
    if n == 0 {
        return Ok(None);
    }
    // Both grid types remove two triangles per omitted interior vertex.
    let count = mesh.indices.len() - 6 * (vertices - n);
    let triples = |start: usize| {
        packet[start..start + 3 * n]
            .chunks_exact(3)
            .map(|p| [p[0] as f32, p[1] as f32, p[2] as f32])
            .collect()
    };
    let indices = packet[2 + 6 * n..2 + 6 * n + count]
        .iter()
        .map(|&i| i as u32)
        .collect();
    Ok(Some((
        Geometry {
            positions: triples(2),
            normals: triples(2 + 3 * n),
            indices,
        },
        packet[1],
    )))
}
