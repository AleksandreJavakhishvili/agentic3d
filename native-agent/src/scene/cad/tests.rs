use super::*;

fn bands() -> Value {
    let mut source = crate::scene::tests::scene();
    source["materials"]["ink"] = json!({"kind":"matte","color":"#111111","roughness":0.5});
    source["shapes"] = json!({"tube":{
        "kind":"sweep","path":[[0,0,0],[0,0,2],[0,0,4],[0,0,6]],"radius":0.5
    }});
    source["parts"] = json!({
        "end":{"shape":"procedural","asset":"tube","sweepSpans":[1,3],
               "material":"ink","position":[0,0,0],"dimensions":[1,1,6]},
        "start":{"shape":"procedural","asset":"tube","sweepSpans":[0,1],
                 "material":"clay","position":[0,0,0],"dimensions":[1,1,6]}
    });
    source
}

#[test]
fn unordered_bands_reuse_one_closed_mesh_per_pose() {
    let mut source = bands();
    for name in ["start", "end"] {
        let mut copy = source["parts"][name].clone();
        copy["position"] = json!([2, 0, 0]);
        source["parts"][format!("{name}Copy")] = copy;
    }
    let scene = parse(&source.to_string()).unwrap();
    let frame = cad_frame(&scene, None).unwrap();
    assert_eq!(frame.instances.len(), 2);
    for part in &frame.instances {
        assert!(part.name.starts_with("start"));
        assert!(part.mesh == (Shape::Procedural, Some("tube"), None));
        let mesh = &frame.meshes[&part.mesh];
        let points: Vec<_> = mesh
            .positions
            .iter()
            .map(|&p| part.pose.position(p, part.dimensions))
            .collect();
        assert_eq!(shell::shells(&points, &mesh.indices).unwrap().len(), 1);
    }
}

#[test]
fn rejects_missing_or_overlapping_spans() {
    for (first, last) in [([0, 1], [2, 3]), ([0, 1], [1, 2]), ([0, 2], [1, 3])] {
        let mut source = bands();
        source["parts"]["start"]["sweepSpans"] = json!(first);
        source["parts"]["end"]["sweepSpans"] = json!(last);
        let scene = parse(&source.to_string()).unwrap();
        assert!(cad_frame(&scene, None).is_err());
    }
}

#[test]
fn requires_exact_world_transform() {
    for (field, value) in [
        ("position", json!([0, 0, 1e-9])),
        ("rotation", json!([0, 0, 1])),
        ("dimensions", json!([1, 1, 7])),
    ] {
        let mut source = bands();
        source["parts"]["end"][field] = value;
        let scene = parse(&source.to_string()).unwrap();
        assert!(cad_frame(&scene, None).is_err(), "{field}");
    }
}

#[test]
fn material_filter_must_leave_complete_coverage() {
    let mut source = bands();
    let scene = parse(&source.to_string()).unwrap();
    for material in ["ink", "clay"] {
        assert!(cad_frame(&scene, Some(material)).is_err());
    }
    source["parts"]["end"]["material"] = json!("clay");
    let scene = parse(&source.to_string()).unwrap();
    assert_eq!(cad_frame(&scene, Some("clay")).unwrap().instances.len(), 1);
}

#[test]
fn complementary_ranges_on_different_assets_stay_separate() {
    let mut source = bands();
    source["shapes"]["other"] = source["shapes"]["tube"].clone();
    source["parts"]["end"]["asset"] = json!("other");
    let scene = parse(&source.to_string()).unwrap();
    assert!(cad_frame(&scene, None).is_err());
}
