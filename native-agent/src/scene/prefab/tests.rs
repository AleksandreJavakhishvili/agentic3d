use super::super::{evaluate, parse, physics, tests::scene, world_pose, Pose, Vector};
use serde_json::{json, Value};

fn close(a: Vector, b: Vector) {
    for i in 0..3 {
        assert!((a[i] - b[i]).abs() < 1e-9, "{a:?} != {b:?}");
    }
}

#[test]
fn lantern_run_includes_all_placements_in_render_and_export() {
    let mut source: Value =
        serde_json::from_str(include_str!("../../../../examples/lantern-run.json")).unwrap();
    // Replay handles the game separately from scene parsing.
    source.as_object_mut().unwrap().remove("game").unwrap();
    let scene = parse(&source.to_string()).unwrap();
    assert_eq!(scene.parts.len(), 87);
    for input in [None, Some(&source)] {
        let frame = evaluate(&scene, input).unwrap();
        assert_eq!(frame.instances.len(), 87);
        for (name, position) in [
            ("stripe0_north", [-190., 24., 0.06]),
            ("lamp3_globe", [132., -12., 5.]),
        ] {
            let object = frame.instances.iter().find(|i| i.name == name).unwrap();
            close(object.pose.origin, position);
        }
    }
}

fn assembly() -> Value {
    let mut s = scene();
    let part = s.as_object_mut().unwrap().remove("parts").unwrap();
    s["prefabs"] = json!({"unit":{"parts":part}});
    s["instances"] =
        json!({"left_arm":{"prefab":"unit","position":[10,20,30],"rotation":[0,0,90]}});
    s
}

#[test]
fn only_roots_receive_the_placement_and_overrides_stay_local() {
    let mut s = assembly();
    s["materials"]["gold"] = s["materials"]["clay"].clone();
    let parts = &mut s["prefabs"]["unit"]["parts"];
    parts["base"]["rotation"] = json!([90, 0, 0]);
    parts["end_cap"] = json!({"shape":"box","material":"clay","dimensions":[1,1,1],"parent":"base","position":[0,0,2]});
    s["instances"]["left_arm"]["materials"] = json!({"end_cap":"gold"});
    s["instances"]["right"] = json!({"prefab":"unit","position":[0,0,0]});
    let scene = parse(&s.to_string()).unwrap();
    let cap = &scene.parts["left_arm_end_cap"];
    assert_eq!(cap.parent.as_deref(), Some("left_arm_base"));
    assert_eq!(cap.material, "gold");
    assert_eq!(scene.parts["right_end_cap"].material, "clay");
    let pose = world_pose("left_arm_end_cap", &scene.parts, &mut Default::default()).unwrap();
    close(pose.origin, [10., 21., 33.]);
    close(pose.axes[2], [1., 0., 0.]);
}

#[test]
fn rigid_root_has_composed_orientation_and_world_velocity() {
    let mut s = assembly();
    s["physics"] = json!({"backend":"native","bodies":{}});
    s["prefabs"]["unit"]["bodies"] =
        json!({"base":{"type":"dynamic","shape":"box","velocity":[12,0,0]}});
    for angle in [-90., 90., 24.] {
        s["instances"]["left_arm"]["rotation"] = json!([17, angle, 0]);
        s["prefabs"]["unit"]["parts"]["base"]["rotation"] = json!([0, 0, 31]);
        let scene = parse(&s.to_string()).unwrap();
        let run = physics::Run::new(&scene, 1, None).unwrap();
        assert_eq!(run.names, ["left_arm_base"]);
        let body = run.world.bodies().next().unwrap();
        let expected = Pose::from_xyz([10., 20., 30.], [17., angle, 0.])
            .compose(Pose::from_xyz([1., 2., 3.], [0., 0., 31.]));
        close(body.position, expected.origin);
        close(body.velocity, [12., 0., 0.]);
        for (a, b) in body.axes().into_iter().zip(expected.axes) {
            close(a, b);
        }
    }
}

#[test]
fn invalid_or_unsupported_prefabs_fail_instead_of_disappearing() {
    let mut s = assembly();
    s["prefabs"]["unit"]["bodies"] = json!({"base":{"type":"fixed","shape":"box"}});
    s["physics"] = json!({"backend":"native","bodies":{}});
    for (path, value) in [
        ("/instances/left_arm/prefab", json!("absent")),
        ("/instances/left_arm/materials", json!({"missing":"clay"})),
        ("/prefabs/unit/parts/base/parent", json!("missing")),
        ("/prefabs/unit/parts/base/parent", json!("base")),
        ("/prefabs/unit/bodies", json!({"missing":{}})),
        ("/prefabs/unit/bodies/base/compound", json!({})),
        ("/prefabs/unit/joints", json!({})),
        (
            "/physics/bodies/left_arm_base",
            s["prefabs"]["unit"]["bodies"]["base"].clone(),
        ),
        (
            "/parts",
            json!({"left_arm_base":s["prefabs"]["unit"]["parts"]["base"]}),
        ),
        (
            "/instances",
            json!({("a".repeat(60)):s["instances"]["left_arm"]}),
        ),
    ] {
        let mut bad = s.clone();
        let (parent, key) = path.rsplit_once('/').unwrap();
        bad.pointer_mut(parent).unwrap()[key] = value;
        assert!(parse(&bad.to_string()).is_err(), "{path}");
    }
    s.as_object_mut().unwrap().remove("physics");
    assert!(parse(&s.to_string()).is_err());
}

#[test]
fn expansion_budget_counts_placements_and_duplicate_fields_are_rejected() {
    let mut s = assembly();
    let placement = s["instances"]["left_arm"].clone();
    for i in 1..512 {
        s["instances"][format!("copy{i}")] = placement.clone();
    }
    assert_eq!(parse(&s.to_string()).unwrap().parts.len(), 512);
    s["instances"]["extra"] = placement;
    assert!(parse(&s.to_string()).err().unwrap().contains("512"));

    let mut s = assembly();
    s["instances"]["left_arm"]["materials"] = json!({"base":"clay"});
    let duplicate = s
        .to_string()
        .replace(r#""base":"clay""#, r#""base":"gold","base":"clay""#);
    assert!(parse(&duplicate).err().unwrap().contains("duplicate field"));
}
