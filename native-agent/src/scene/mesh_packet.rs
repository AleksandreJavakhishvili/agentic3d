//! Indexed records consumed by the shared rigid geometry kernels.
use super::{Geometry, Instance};

pub(super) fn size(mesh: &Geometry) -> usize {
    2 + 3 * mesh.positions.len() + mesh.indices.len()
}

pub(super) fn append_mesh(packet: &mut Vec<f64>, mesh: &Geometry) {
    packet.extend([(3 * mesh.positions.len()) as f64, mesh.indices.len() as f64]);
    packet.extend(mesh.positions.iter().flatten().copied().map(f64::from));
    packet.extend(mesh.indices.iter().copied().map(f64::from));
}

pub(super) fn append_instance(packet: &mut Vec<f64>, id: usize, part: &Instance<'_>) {
    packet.extend([id as f64, 1.]);
    packet.extend(part.pose.matrix(part.dimensions));
}
