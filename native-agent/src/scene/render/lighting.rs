//! Camera-relative light patches in preview order.
use super::super::{asset::unit, coordinates, dot, projection::basis, Light, Names, Scene, Vector};
use serde_json::{json, Value};
use std::array::from_fn;

fn available_name(lights: &Names<Light>, first: &str, prefix: &str) -> String {
    let mut name = first.to_owned();
    let mut suffix = 1;
    while lights.contains_key(&name) {
        name = format!("{prefix}{suffix}");
        suffix += 1;
    }
    name
}

fn distance_squared(a: Vector, b: Vector) -> f64 {
    let delta = from_fn(|i| a[i] - b[i]);
    dot(delta, delta)
}

pub(super) fn rigs(scene: &Scene, strategy: &str) -> Result<Vec<(&'static str, Value)>, String> {
    let mut result = vec![("original", json!({}))];
    let camera = &scene.camera.0;
    let target = camera.target;
    let [right, up, forward] = basis(camera.eye, target, 0.)?;
    match strategy {
        "camera-fill" | "fill-sweep" => {
            // Keep the emitter behind the orthographic ray origins.
            let position = from_fn(|i| camera.eye[i] - forward[i] * (camera.span * 0.05));
            if coordinates(position) {
                let id = available_name(&scene.lights, "fill", "cameraFill");
                let distance = distance_squared(position, target).sqrt();
                // The first two passes match camera-fill, including at the power cap.
                let base = (2. * distance.powi(2) * (-scene.exposure).exp2()).min(1e6);
                let levels = [
                    ("camera fill", 1.),
                    ("half fill", 0.5),
                    ("double fill", 2.),
                    ("quarter fill", 0.25),
                    ("quadruple fill", 4.),
                ];
                let count = if strategy == "camera-fill" {
                    1
                } else {
                    levels.len()
                };
                let mut capped = false;
                for &(label, factor) in &levels[..count] {
                    let power = (base * factor).min(1e6);
                    if power == 1e6 {
                        if capped {
                            continue;
                        }
                        capped = true;
                    }
                    let light = json!({
                        "position": position,
                        "target": target,
                        "size": (distance * 0.8).clamp(0.01, 1000.),
                        "power": power,
                        "color": "#ffffff",
                    });
                    result.push((label, json!({"lights": {(id.clone()): light}})));
                }
            }
        }
        "studio" => {
            let names = ["studioKey", "studioFill", "studioRim"]
                .map(|name| available_name(&scene.lights, name, name));
            let distance = camera.span * 1.35;
            let size = |scale: f64| (scale * distance).clamp(0.01, 1000.);
            let floor = camera.span.powi(2) * 0.01;
            let existing: f64 = scene
                .lights
                .values()
                .map(|light| light.power / floor.max(distance_squared(target, light.position)))
                .sum();
            let power = ((existing * 2.).max(6.) * distance.powi(2)).min(1e6);

            for (side, index) in [(-1., 0), (1., 1)] {
                'style: for (labels, rise, front, width, fill, rim, gain) in [
                    (["soft left", "soft right"], 0.95, 0.84, 1., 0.48, 0.65, 1.),
                    (["strip left", "strip right"], 0.48, 0.84, 0.2, 0.16, 1., 1.),
                    (
                        ["side left", "side right"],
                        0.48,
                        0.48,
                        0.38,
                        0.05,
                        0.45,
                        5.,
                    ),
                ] {
                    let mut lights = json!({});
                    let panels = [
                        ([1., rise, front], width, 1.15, 1.),
                        ([-1., 0.12, 1.25], 1.1, 1., fill),
                        ([-1., 0.88, -0.7], 0.28, 1.2, rim),
                    ];
                    for (name, ([x, y, z], w, h, strength)) in names.iter().zip(panels) {
                        let direction = unit(from_fn(|i| {
                            right[i] * (x * side) + up[i] * y - forward[i] * z
                        }))
                        .ok_or("Invalid studio panel direction")?;
                        let position = from_fn(|i| target[i] + direction[i] * distance);
                        if !coordinates(position) {
                            continue 'style;
                        }
                        lights[name.as_str()] = json!({
                            "position": position,
                            "target": target,
                            "size": size(w),
                            "height": size(h),
                            "power": (power * strength * gain).min(1e6),
                            "color": "#ffffff",
                        });
                    }
                    result.push((labels[index], json!({"lights": lights})));
                }
            }
        }
        _ => return Err(format!("Unknown lighting strategy: {strategy}")),
    }
    if result.len() == 1 {
        return Err(format!("No {strategy} rigs within scene bounds"));
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scene() -> Scene {
        let mut source = super::super::super::tests::scene();
        source["camera"] = json!({"eye":[10,-95,0],"target":[10,5,0],"span":100});
        serde_json::from_value(source).unwrap()
    }

    #[test]
    fn fill_preserves_existing_lights_and_compensates_exposure() {
        let mut scene = scene();
        scene.exposure = 1.;
        for name in ["fill", "cameraFill1"] {
            scene.lights.insert(
                name.into(),
                serde_json::from_value(json!({
                    "position":[0,0,1], "size":1, "power":1, "color":"#ffffff"
                }))
                .unwrap(),
            );
        }
        let candidates = rigs(&scene, "camera-fill").unwrap();
        assert_eq!(
            candidates,
            vec![
                ("original", json!({})),
                (
                    "camera fill",
                    json!({"lights":{"cameraFill2":{
                        "position":[10.,-100.,0.], "target":[10.,5.,0.],
                        "size":84., "power":11025., "color":"#ffffff"
                    }}})
                ),
            ]
        );
    }

    #[test]
    fn sweep_keeps_weaker_levels_when_baseline_is_capped() {
        let mut scene = scene();
        scene.camera.0.eye[1] = -1500.;
        let candidates = rigs(&scene, "fill-sweep").unwrap();
        assert_eq!(&candidates[..2], rigs(&scene, "camera-fill").unwrap());
        let powers: Vec<_> = candidates
            .iter()
            .skip(1)
            .map(|(_, patch)| patch["lights"]["fill"]["power"].as_f64().unwrap())
            .collect();
        assert_eq!(powers, [1e6, 5e5, 2.5e5]);
    }

    #[test]
    fn studio_order_and_bounds() {
        let mut scene = scene();
        let labels = |scene: &Scene| {
            rigs(scene, "studio")
                .unwrap()
                .into_iter()
                .map(|(name, _)| name)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            labels(&scene),
            [
                "original",
                "soft left",
                "strip left",
                "side left",
                "soft right",
                "strip right",
                "side right"
            ]
        );
        // Only the strip and side keys on the right cross the X limit.
        scene.camera.0.eye[0] = 9908.;
        scene.camera.0.target[0] = 9908.;
        assert_eq!(
            labels(&scene),
            [
                "original",
                "soft left",
                "strip left",
                "side left",
                "soft right"
            ]
        );
        scene.camera.0.eye[0] = 10000.;
        scene.camera.0.target[0] = 10000.;
        assert!(rigs(&scene, "studio").is_err());
        scene.camera.0.eye[1] = -10000.;
        assert!(rigs(&scene, "camera-fill").is_err());
    }
}
