use super::{dot, projection::basis, Frame, Scene};
use agentic3d_rigid::visibility;
use std::collections::BTreeMap;

pub(super) fn mask(
    scene: &Scene,
    frame: &Frame<'_>,
    width: usize,
    height: usize,
    crop: [usize; 4],
    objects: Option<&[String]>,
    auto: bool,
) -> Result<(Vec<u8>, Option<String>), String> {
    let camera = &scene.camera.0;
    let [right, up, forward] = basis(camera.eye, camera.target, 0.)?;
    let rows = [right, up, forward.map(|v| -v)];
    let mut include = vec![objects.is_none(); frame.instances.len()];
    if let Some(names) = objects {
        let known: BTreeMap<&str, usize> = frame
            .instances
            .iter()
            .enumerate()
            .map(|(i, part)| (part.name.as_ref(), i))
            .collect();
        for name in names {
            let &index = known
                .get(name.as_str())
                .ok_or_else(|| format!("Unknown metering object {name}"))?;
            include[index] = true;
        }
    }
    let mut instances = Vec::with_capacity(frame.instances.len());
    for (part, include) in frame.instances.iter().zip(include) {
        let mesh = &frame.meshes[&part.mesh];
        let mut view = [0.; 16];
        for (i, row) in rows.into_iter().enumerate() {
            for j in 0..3 {
                view[4 * j + i] = dot(row, part.pose.axes[j].map(|v| v * part.dimensions[j]));
            }
            view[12 + i] = dot(row, part.pose.origin) - dot(row, camera.eye);
        }
        view[15] = 1.;
        instances.push(visibility::Instance {
            positions: &mesh.positions,
            indices: &mesh.indices,
            view,
            include,
        });
    }
    let (mask, excluded) = visibility::mask(
        width,
        height,
        height as f64 / camera.span,
        crop,
        auto,
        &instances,
    )
    .ok_or("Invalid visibility geometry or crop")?;
    if !mask.contains(&1) {
        return Err("No foreground pixels. Check camera framing or increase resolution.".into());
    }
    Ok((mask, excluded.map(|i| frame.instances[i].name.to_string())))
}
