"""Read paired fixture descriptions, sample Bullet via Blender's evaluated transforms."""
import json
import math
from pathlib import Path
import sys

import bpy


def trajectory(case):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = case["hz"]
    scene.render.fps_base = 1
    scene.gravity = (0, 0, -case["gravity"] / 1000)
    scene.frame_end = case["hz"] + 1
    marble = None
    for name, part in case["parts"].items():
        sphere = part["shape"] == "sphere"
        if sphere:
            bpy.ops.mesh.primitive_uv_sphere_add(radius=part["dimensions"][0] / 2000)
        else:
            bpy.ops.mesh.primitive_cube_add(size=1)
            bpy.context.object.scale = [x / 1000 for x in part["dimensions"]]
            bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        obj = bpy.context.object
        obj.location = [x / 1000 for x in part["position"]]
        obj.rotation_euler = [math.radians(v) for v in part.get("rotation", [0, 0, 0])]
        bpy.ops.rigidbody.object_add()
        body = obj.rigid_body
        body.type = "ACTIVE" if sphere else "PASSIVE"
        body.collision_shape = part["shape"].upper()
        body.mass = case["mass"]
        body.friction = case["friction"]
        body.restitution = case["restitution"]
        body.linear_damping = body.angular_damping = 0
        body.use_deactivation = False
        body.use_margin = True
        body.collision_margin = 0
        if sphere:
            marble = obj
    world = scene.rigidbody_world
    world.substeps_per_frame = 1
    world.solver_iterations = 10
    world.time_scale = 1
    world.point_cache.frame_start = 1
    world.point_cache.frame_end = scene.frame_end
    samples = []
    for frame in range(1, scene.frame_end + 1):
        scene.frame_set(frame)
        matrix = marble.evaluated_get(bpy.context.evaluated_depsgraph_get()).matrix_world
        samples.append([1000 * matrix.translation.x, 1000 * matrix.translation.z])
    return samples


root = Path(sys.argv[sys.argv.index("--") + 1])
runs = []
for case in json.loads((root / "cases.json").read_text()):
    result = trajectory(case)
    runs.append(dict(samples=result, identical=result == trajectory(case)))
(root / "bullet.json").write_text(json.dumps(dict(version=bpy.app.version_string, runs=runs)))
