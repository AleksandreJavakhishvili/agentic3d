use super::{
    asset::{cross, unit},
    Geometry, Vector,
};
pub(super) fn basis(position: Vector, target: Vector, roll: f64) -> Result<[Vector; 3], String> {
    let forward =
        unit(std::array::from_fn(|i| target[i] - position[i])).ok_or("Invalid view direction")?;
    let axis = if forward[2].abs() > 0.999999 {
        [0., 1., 0.]
    } else {
        [0., 0., 1.]
    };
    let right = unit(cross([0.; 3], forward, axis)).ok_or("Invalid camera basis")?;
    let up = cross([0.; 3], right, forward);
    let (s, c) = roll.to_radians().sin_cos();
    let right = std::array::from_fn(|i| right[i] * c + up[i] * s);
    Ok([right, cross([0.; 3], right, forward), forward])
}

pub(super) fn fill_normals(g: &mut Geometry) {
    if !g.normals.is_empty() {
        return;
    }
    g.normals.resize(g.positions.len(), [0.; 3]);
    for t in g.indices.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| g.positions[i as usize].map(f64::from));
        let n = cross(a, b, c);
        for &i in t {
            let current = &mut g.normals[i as usize];
            *current = std::array::from_fn(|k| (current[k] as f64 + n[k]) as f32);
        }
    }
    for n in &mut g.normals {
        *n = unit(n.map(f64::from)).unwrap_or_default().map(|x| x as f32);
    }
}
impl Geometry {
    pub(super) fn vertex_world(
        &self,
        i: usize,
        pose: super::Pose,
        dimensions: Vector,
    ) -> (Vector, Vector) {
        let delta = pose.rotate(std::array::from_fn(|k| {
            self.positions[i][k] as f64 * dimensions[k]
        }));
        let position = std::array::from_fn(|k| pose.origin[k] + delta[k]);
        let normal = unit(pose.rotate(std::array::from_fn(|k| {
            self.normals[i][k] as f64 / dimensions[k]
        })))
        .unwrap_or_default();
        (position, normal)
    }
}
