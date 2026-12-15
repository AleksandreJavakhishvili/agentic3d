"""Benchmark adapter only. Consume the exact Agentic3D triangle stream."""
import json
import math
from pathlib import Path
import struct
import sys
import time

import bpy
from mathutils import Matrix, Vector
import numpy as np

folder, backend, count = sys.argv[sys.argv.index("--") + 1:]
folder = Path(folder)
raw = (folder / "frame.bin").read_bytes()
triangles, materials, panels, width, height, flags = struct.unpack_from("<6I", raw)
if flags & 0x10000000:
    raise ValueError("Matched Cycles control requires aperture zero")
if flags & 0x20000000:
    raise ValueError("Matched Cycles control requires untextured materials")
data = np.frombuffer(raw, dtype="<f4", offset=24).reshape((-1, 4))
camera = data[:4]
n = triangles * 3
vertices = data[4:4+n]
normals = data[4+n:4+2*n]
surfaces = data[4+2*n:4+2*n+2*materials].reshape((-1, 8))
lights = data[4+2*n+2*materials:].reshape((-1, 4, 4))
assert len(lights) == panels and camera[2, 3] == 0
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = flags & 4095
scene.cycles.use_adaptive_sampling = False
scene.cycles.use_denoising = True
scene.cycles.denoiser = "OPENIMAGEDENOISE"
scene.cycles.device = "CPU"
device = "CPU"
if backend == "metal":
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    devices = prefs.get_devices_for_type("METAL")
    for d in devices:
        d.use = d.type == "METAL"
    device = next(d.name for d in devices if d.use)
    scene.cycles.device = "GPU"
scene.render.resolution_x = width
scene.render.resolution_y = height
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGB"
scene.view_settings.view_transform = "AgX"

def add(data, location, right, up):
    obj = bpy.data.objects.new(data.name, data)
    scene.collection.objects.link(obj)
    obj.matrix_world = Matrix((right, up, Vector(right).cross(Vector(up)))).transposed().to_4x4()
    obj.location = location
    return obj

cam = bpy.data.cameras.new("Orthographic")
cam.type = "ORTHO"
cam.ortho_scale = camera[1, 3] * max(1, width / height)
scene.camera = add(cam, camera[0,:3], camera[1,:3], camera[2,:3])
for position, right, up, radiance in lights:
    lamp = bpy.data.lights.new("Panel", "AREA")
    lamp.shape = "RECTANGLE"
    lamp.size = position[3] * 2
    lamp.size_y = right[3] * 2
    peak = max(radiance[:3])
    lamp.energy = peak * math.pi * lamp.size * lamp.size_y
    lamp.color = radiance[:3] / peak
    add(lamp, position[:3], right[:3], up[:3])

mesh = bpy.data.meshes.new("Benchmark")
obj = bpy.data.objects.new("Benchmark", mesh)
scene.collection.objects.link(obj)
for r,g,b,kind,rough,ior,dispersion,pad in surfaces:
    assert kind in (0,1)
    mat = bpy.data.materials.new("Surface")
    mat.use_nodes = True
    inputs = mat.node_tree.nodes.get("Principled BSDF").inputs
    inputs["Base Color"].default_value = (r,g,b,1)
    inputs["Metallic"].default_value = kind
    inputs["Roughness"].default_value = rough
    inputs["IOR"].default_value = ior
    mesh.materials.append(mat)
mesh.vertices.add(n)
mesh.vertices.foreach_set("co", vertices[:,:3].copy().ravel())
mesh.loops.add(n)
mesh.loops.foreach_set("vertex_index", np.arange(n,dtype=np.int32))
mesh.polygons.add(triangles)
mesh.polygons.foreach_set("loop_start", np.arange(0,n,3,dtype=np.int32))
mesh.polygons.foreach_set("material_index", vertices[::3,3].astype(np.int32))
mesh.polygons.foreach_set("use_smooth", np.ones(triangles,dtype=bool))
mesh.update(calc_edges=True)
mesh.normals_split_custom_set_from_vertices(normals[:,:3].tolist())
assert len(mesh.polygons) == triangles
scene.render.filepath = str(folder / ("cycles-" + backend + ".png"))
if backend == "metal" and (folder / "scene.json").exists():
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / "comparison.blend"),compress=True)
runs = []
for i in range(int(count)+1):
    start = time.perf_counter()
    bpy.ops.render.render(write_still=True)
    runs.append(1000 * (time.perf_counter()-start))
    print("MEASURED", backend, runs[-1], flush=True)
(folder / ("cycles-" + backend + ".json")).write_text(json.dumps(dict(
    device=device, version=bpy.app.version_string, warmupMs=runs[0], runsMs=runs[1:])))
