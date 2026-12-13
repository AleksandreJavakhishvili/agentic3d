"""Render a studio Frame with Blender's Python module."""

import argparse
import json
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector


def linear_rgb(hex_color):
    def decode(byte):
        c = byte / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055)**2.4

    return tuple(map(decode, bytes.fromhex(hex_color[1:])))


def material(name, kind, color, roughness, ior=None):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.diffuse_color = (*linear_rgb(color), 1)
    tree = mat.node_tree
    shader = tree.nodes["Principled BSDF"]
    if kind == "glass":
        tree.nodes.remove(shader)
        shader = tree.nodes.new("ShaderNodeBsdfGlass")
        shader.inputs["Color"].default_value = mat.diffuse_color
        shader.inputs["IOR"].default_value = ior if ior is not None else 2.417
        tree.links.new(shader.outputs[0], tree.nodes["Material Output"].inputs["Surface"])
    else:
        shader.inputs["Base Color"].default_value = mat.diffuse_color
        shader.inputs["Metallic"].default_value = float(kind == "metal")
        if ior is not None:
            shader.inputs["IOR"].default_value = ior
    shader.inputs["Roughness"].default_value = roughness
    return mat


def add_object(scene, name, data, position=(0, 0, 0), target=None):
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    obj.location = position
    if target is not None:
        obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()
    return obj


def make_mesh(name, geometry, vertices):
    mesh = bpy.data.meshes.new(name)
    faces = np.asarray(geometry["indices"], dtype=np.int32).reshape(-1, 3)
    mesh.from_pydata(vertices.tolist(), [], faces.tolist())
    mesh.update()
    if geometry.get("normals"):
        normals = np.asarray(geometry["normals"], dtype=np.float32).reshape(-1, 3)
        mesh.polygons.foreach_set("use_smooth", np.ones(len(faces), dtype=bool))
        mesh.normals_split_custom_set_from_vertices(normals.tolist())
    mesh.materials.append(None)  # Instances override this slot independently.
    return mesh


def add_model(scene, model, materials):
    cache = {}
    bottom = float("inf")
    for name, instance in model["objects"].items():
        key = instance["mesh"]
        if key not in cache:
            geometry = model["meshes"][key]
            vertices = np.asarray(geometry["positions"], dtype=np.float32).reshape(-1, 3)
            cache[key] = make_mesh(key, geometry, vertices), vertices
        mesh, vertices = cache[key]
        world = np.asarray(instance["matrix"], dtype=np.float32).reshape(4, 4, order="F")
        if len(vertices):
            # A rotated bounding box can leave the model hovering above the floor.
            bottom = min(bottom, float((vertices @ world[2, :3]).min() + world[2, 3]))
        obj = add_object(scene, name, mesh)
        matrix = Matrix(world.tolist())
        if not matrix.to_3x3().is_orthogonal_axis_vectors:
            # Blender decomposes object transforms into translation, rotation and scale.
            obj.data = mesh.copy()
            obj.data.transform(matrix)
        else:
            obj.matrix_world = matrix
        slot = obj.material_slots[0]
        slot.link = "OBJECT"
        slot.material = materials[instance["material"]]
    return bottom if np.isfinite(bottom) else 0.0


def studio(scene, lights, bottom, extent):
    floor = bpy.data.meshes.new("Sweep")
    floor.from_pydata([(-extent, -extent, 0), (extent, -extent, 0),
                       (extent, extent, 0), (-extent, extent, 0)], [], [(0, 1, 2, 3)])
    porcelain = material("Warm porcelain", "matte", "#faf9f8", 0.38)
    # Simulate a darker reflection card below the subject without dimming the backdrop.
    tree = porcelain.node_tree
    paths = tree.nodes.new("ShaderNodeLightPath")
    mix = tree.nodes.new("ShaderNodeMixRGB")
    mix.inputs[1].default_value = porcelain.diffuse_color
    mix.inputs[2].default_value = (0.21, 0.205, 0.20, 1)
    tree.links.new(paths.outputs["Is Glossy Ray"], mix.inputs[0])
    tree.links.new(mix.outputs[0], tree.nodes["Principled BSDF"].inputs["Base Color"])
    floor.materials.append(porcelain)
    add_object(scene, "Studio floor", floor, (0, 0, bottom))

    for name, spec in lights.items():
        light = bpy.data.lights.new(name, "AREA")
        light.shape = "SQUARE"
        light.size = spec["size"]
        light.energy = spec["power"]
        light.color = linear_rgb(spec["color"])
        add_object(scene, name, light, spec["position"], (0, 0, 0))

    # Alternating softboxes and dark flags give polished surfaces distinct edges.
    scene.world = bpy.data.worlds.new("Reflection tent")
    scene.world.use_nodes = True
    tree = scene.world.node_tree
    coord = tree.nodes.new("ShaderNodeTexCoord")
    wave = tree.nodes.new("ShaderNodeTexWave")
    wave.wave_type = "BANDS"
    wave.bands_direction = "Y"
    wave.inputs["Scale"].default_value = 2.1
    ramp = tree.nodes.new("ShaderNodeValToRGB")
    dark, bright = ramp.color_ramp.elements
    dark.position, dark.color = 0.33, (0.012, 0.013, 0.016, 1)
    bright.position, bright.color = 0.46, (0.57, 0.59, 0.62, 1)
    tree.links.new(coord.outputs["Normal"], wave.inputs["Vector"])
    tree.links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
    tree.links.new(ramp.outputs["Color"], tree.nodes["Background"].inputs["Color"])
    for i, node in enumerate((coord, wave, ramp)):
        node.location = (-900 + i * 260, 0)


def render(frame, output, width, height, samples, blend):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    spec = frame["scene"]
    scene.name = spec["name"]
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 0.001
    scene.unit_settings.length_unit = "MILLIMETERS"
    scene.render.engine = "CYCLES"
    scene.cycles.samples = samples
    scene.cycles.blur_glossy = 0.0
    scene.cycles.max_bounces = 24
    scene.cycles.transmission_bounces = 20
    scene.cycles.glossy_bounces = 12
    scene.cycles.sample_clamp_indirect = 12
    scene.cycles.use_denoising = True
    scene.cycles.adaptive_threshold = 0.025
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = spec["exposure"]
    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = str(output.resolve())

    camera = spec["camera"]
    data = bpy.data.cameras.new("Camera")
    data.type = "ORTHO"
    data.sensor_fit = "VERTICAL"
    data.ortho_scale = camera["span"]
    scene.camera = add_object(scene, "Camera", data, camera["eye"], camera["target"])
    extent = max(200, Vector(camera["eye"]).length + 20 * camera["span"] * max(1, width / height))
    data.clip_start = 0.001
    data.clip_end = 10 * extent
    materials = {name: material(name, **params) for name, params in spec["materials"].items()}
    bottom = add_model(scene, frame["model"], materials)
    studio(scene, spec["lights"], bottom, extent)
    if blend:
        bpy.context.preferences.filepaths.save_version = 0
        bpy.ops.wm.save_as_mainfile(filepath=str(blend.resolve()), compress=True)
    bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("width", type=int)
    parser.add_argument("height", type=int)
    parser.add_argument("samples", type=int)
    parser.add_argument("blend", type=Path, nargs="?")
    args = parser.parse_args()
    render(json.loads(args.input.read_text()), args.output, args.width, args.height,
           args.samples, args.blend)
