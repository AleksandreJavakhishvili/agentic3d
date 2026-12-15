"""Run in background Blender from the directory containing product.glb."""
import json
import struct
from pathlib import Path

import bpy
import numpy as np
from mathutils import Quaternion

source = Path(__file__).resolve().with_name("product.glb")
target = source.with_name("spin.glb")


def read_glb(path):
    data = path.read_bytes()
    magic, version, length, size, kind = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, length, kind) == (b"glTF", 2, len(data), b"JSON")
    doc = json.loads(data[20:20 + size])
    length, kind = struct.unpack_from("<I4s", data, 20 + size)
    blob = data[28 + size:]
    assert kind == b"BIN\0" and length == len(blob)
    return doc, blob


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = 24
    assert bpy.ops.import_scene.gltf(filepath=str(path)) == {'FINISHED'}
    scene.frame_set(0)
    return scene


def vertices(scene):
    # Blender (x,y,z) maps to glTF (x,z,-y).
    for obj in sorted(scene.objects, key=lambda o: o.name):
        if obj.type != 'MESH':
            continue
        xyz = np.empty(len(obj.data.vertices) * 3, dtype=np.float32)
        obj.data.vertices.foreach_get("co", xyz)
        m = np.array(obj.matrix_world)
        world = np.einsum("ij,kj->ik", xyz.reshape(-1, 3), m[:3, :3]) + m[:3, 3]
        yield world[:, [0, 2, 1]] * [1, 1, -1]


doc, original = read_glb(source)
roots = doc["scenes"][0]["nodes"]
parent = len(doc["nodes"])
assert sorted(roots) == list(range(parent)) and len(doc["scenes"]) == 1
assert not doc.get("animations") and not doc.get("cameras")
scene = load(source)
assert len(scene.objects) == parent == len(doc["meshes"])
base = np.concatenate(list(vertices(scene)))
low, high = base.min(0), base.max(0)
pivot = (low + high) / 2
pivot[1] = 0
for node in doc["nodes"]:
    assert "matrix" not in node and "children" not in node
    node["translation"] = (np.array(node.get("translation", [0]*3)) - pivot).tolist()
doc["nodes"].append(dict(name="Turntable", translation=pivot.tolist(), children=roots))
doc["scenes"][0]["nodes"] = [parent]

# Append only animation bytes, retaining all original geometry and extensions.
blob = bytearray(original)


def accessor(values, kind, **bounds):
    data = np.asarray(values, dtype="<f4").tobytes()
    view = len(doc["bufferViews"])
    doc["bufferViews"].append(dict(buffer=0, byteOffset=len(blob), byteLength=len(data)))
    blob.extend(data)
    doc["accessors"].append(dict(bufferView=view, componentType=5126,
                                 count=len(values), type=kind, **bounds))
    return len(doc["accessors"]) - 1


# glTF LINEAR rotations use spherical interpolation. Keep adjacent arcs short
# and end at negative identity so the quaternion path is continuous.
times = np.arange(17) / 4
rotations = []
for t in times:
    q = Quaternion((0, 1, 0), float(t * np.pi / 2))
    if rotations and np.dot(rotations[-1], [q.x, q.y, q.z, q.w]) < 0:
        q.negate()
    rotations.append([q.x, q.y, q.z, q.w])
rotations[-1] = [0, 0, 0, -1]
clock = accessor(times, "SCALAR", min=[0], max=[4])
keys = accessor(rotations, "VEC4")
doc["animations"] = [dict(name="Turntable",
    samplers=[dict(input=clock, output=keys, interpolation="LINEAR")],
    channels=[dict(sampler=0, target=dict(node=parent, path="rotation"))])]
doc["buffers"][0]["byteLength"] = len(blob)
header = json.dumps(doc, separators=(",", ":"), allow_nan=False).encode()
header += b" " * (-len(header) % 4)
target.write_bytes(struct.pack("<4sIII4s", b"glTF", 2, 28+len(header)+len(blob),
                               len(header), b"JSON") + header +
                   struct.pack("<I4s", len(blob), b"BIN\0") + blob)

saved, binary = read_glb(target)
assert saved == doc and binary[:len(original)] == original
quats = np.frombuffer(binary, "<f4", offset=len(original)+times.size*4).reshape(-1, 4)
np.testing.assert_allclose(np.linalg.norm(quats, axis=1), 1, atol=2e-7)
np.testing.assert_allclose(2*np.arctan2(quats[:, 1], quats[:, 3]), times*np.pi/2, atol=6e-7)
scene = load(target)
root = scene.objects["Turntable"]
assert len(scene.objects) == parent+1 and root.type == 'EMPTY'
assert len(root.children) == parent and all(o.type == 'MESH' for o in root.children)
for frame in (0, 3, 24, 48, 72, 96):
    scene.frame_set(frame)
    angle = frame * np.pi / 48
    c, s = np.cos(angle), np.sin(angle)
    expected = np.einsum("ij,jk->ik", base-pivot, np.array([[c,0,-s],[0,1,0],[s,0,c]])) + pivot
    actual = np.concatenate(list(vertices(scene)))
    assert np.isfinite(actual).all() and np.isfinite(expected).all()
    np.testing.assert_allclose(actual, expected, atol=1e-6, rtol=0)
    assert abs(actual[:,1].min() - low[1]) < 1e-7
print("Verified", parent, "meshes,", len(doc["materials"]), "materials, pivot", pivot,
      "floor", low[1], "duration 4 s")
