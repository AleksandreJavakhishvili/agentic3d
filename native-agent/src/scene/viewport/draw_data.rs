//! Shared native and browser GPU buffer layout. Mesh buffers are immutable.
//! Dynamic arrays retain their allocation so WebGPU can read them from WASM.
use super::{Pose, View};
use std::{collections::BTreeMap, ops::Range};
type Row = [f32; 4];
pub(super) type Shot = [Row; 7 + super::MAX_LIGHTS * 3];
pub(super) struct Batch {
    indices: Range<u32>,
    instances: Range<u32>,
}

pub(super) struct DrawData {
    order: Vec<usize>,
    pub(super) batches: Vec<Batch>,
    pub(super) rows: Vec<[Row; 5]>,
    pub(super) shot: Shot,

    pub(super) draws: Vec<[u32; 4]>,
}
impl DrawData {
    pub(super) fn new(view: &View) -> Result<(Self, Vec<[[f32; 3]; 2]>, Vec<u32>), String> {
        let projection = |p: &super::Projection| {
            let mut rows = [[0.; 4]; 3];
            for (i, axis) in p.axes.iter().enumerate() {
                rows[i][..3].copy_from_slice(&axis.map(|x| x as f32));
            }
            rows[0][3] = (2. * p.scale / p.width as f64) as f32;
            rows[1][3] = (2. * p.scale / p.height as f64) as f32;
            rows
        };
        let [x, y, z] = projection(&view.camera);
        let [a, b, c] = projection(&view.light);
        let mut shot: Shot = [[0.; 4]; 7 + super::MAX_LIGHTS * 3];
        shot[..6].copy_from_slice(&[x, y, z, a, b, c]);
        shot[6] = [
            view.scene.exposure.exp2() as f32,
            view.lights.len() as f32,
            0.,
            0.,
        ];
        for (rows, light) in shot[7..].chunks_exact_mut(3).zip(&view.lights) {
            for (row, values) in rows
                .iter_mut()
                .zip([light.direction, light.half, light.rgb])
            {
                row[..3].copy_from_slice(&values.map(|v| v as f32));
            }
        }
        let mut groups = BTreeMap::<_, Vec<usize>>::new();
        for (i, item) in view.frame.instances.iter().enumerate() {
            groups.entry(item.mesh).or_default().push(i);
        }
        let (mut points, mut faces, mut batches, mut rows, mut order) =
            (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
        for (mesh, items) in groups {
            let geometry = &view.frame.meshes[&mesh];
            let first = faces.len() as u32;
            let offset = points.len() as u32;
            faces.extend(geometry.indices.iter().map(|i| i + offset));
            points.extend(
                geometry
                    .positions
                    .iter()
                    .zip(&geometry.normals)
                    .map(|(&p, &n)| [p, n]),
            );
            let start = rows.len() as u32;
            for i in items {
                let part = &view.frame.instances[i];
                let mat = &view.scene.materials[part.material];
                let mut data = [[0f32; 4]; 5];
                for (row, d) in data.iter_mut().zip(part.dimensions) {
                    row[3] = d as f32;
                }
                data[3][3] = if mat.kind == "metal" { 0.5 } else { 0.06 };
                data[4] = super::color(&mat.color)?.map(|x| x as f32);
                data[4][3] = mat.roughness as f32;
                order.push(i);
                rows.push(data);
            }
            batches.push(Batch {
                indices: first..faces.len() as u32,
                instances: start..rows.len() as u32,
            });
        }

        let draws = Vec::with_capacity(rows.len());
        Ok((
            Self {
                order,
                batches,
                rows,
                shot,
                draws,
            },
            points,
            faces,
        ))
    }
    pub(super) fn update(&mut self, center: [f64; 3], transforms: &[Option<Pose>]) {
        let mut extent = 1f32;
        for (data, &index) in self.rows.iter_mut().zip(&self.order) {
            let Some(pose) = transforms[index] else {
                continue;
            };
            for (row, axis) in data.iter_mut().zip(pose.axes) {
                row[..3].copy_from_slice(&axis.map(|x| x as f32));
            }
            for k in 0..3 {
                data[3][k] = (pose.origin[k] - center[k]) as f32;
            }
            extent = extent.max(
                data[3][..3].iter().map(|v| v.abs()).sum::<f32>()
                    + data[..3].iter().map(|v| v[3]).sum::<f32>(),
            );
        }
        for i in [2, 5] {
            self.shot[i][3] = 0.49 / extent;
        }

        self.draws.clear();
        for batch in &self.batches {
            let mut start = batch.instances.start;
            let mut emit = |a, b| {
                if a < b {
                    self.draws
                        .push([batch.indices.start, batch.indices.end, a, b]);
                }
            };
            for i in batch.instances.clone() {
                if transforms[self.order[i as usize]].is_none() {
                    emit(start, i);
                    start = i + 1;
                }
            }
            emit(start, batch.instances.end);
        }
    }
}
