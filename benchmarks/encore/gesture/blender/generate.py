"""Run Blender 4.5.3 -b --factory-startup ../source.blend --python-exit-code 1 -P generate.py"""
from pathlib import Path
import bpy
import json
import struct
from mathutils import Vector, Quaternion

out = Path(__file__).resolve().parent
s = bpy.context.scene
assert bpy.app.version == (4, 5, 3)
assert (s.frame_start, s.frame_end, s.render.fps, s.render.fps_base) == (0, 120, 60, 1)
bpy.context.preferences.filepaths.save_version = 0
frames = range(121)
names = ('armR pivot', 'elbowR pivot', 'handR pivot')
objects = s.objects
curves = {n: sorted(objects[n].animation_data.action.layers[0].strips[0].channelbag(objects[n].animation_data.action_slot).fcurves, key=lambda f:f.array_index)
          for n in names}
for group in curves.values():
    assert len(group) == 4
    for f in group:
        assert f.data_path == 'rotation_quaternion'
        assert [round(k.co.x, 4) for k in f.keyframe_points] == list(frames)
        assert all(k.interpolation == 'LINEAR' for k in f.keyframe_points)

def snapshot():
    poses = []
    for i in frames:
        s.frame_set(i)
        poses.append({o.name:o.matrix_basis.copy() for o in s.objects})
    return poses

original = snapshot()
source = {n:[Quaternion([f.keyframe_points[i].co.y for f in group]) for i in frames]
          for n,group in curves.items()}

def ease(x):
    x = min(1, max(0, x))
    return x*x*(3-2*x)

def soften(amount):
    # Reduce angular excursion toward the pickup. Keep slightly more wrist
    # articulation and let the distal joints follow the upper arm on recovery.
    for j,n in enumerate(names):
        for i in range(65, 116):
            weight = ease((i-64)/10) * ease((116-i)/(26-2*j))
            q = source[n][i].slerp(source[n][64], amount*weight*(1-.12*j))
            for f,v in zip(curves[n],q):
                f.keyframe_points[i].co.y = v
        for f in curves[n]:
            f.update()
        objects[n].animation_data.action.update_tag()
        objects[n].update_tag()

def measure():
    tip = s.objects['tip']
    center = sum(map(Vector, tip.bound_box), Vector())/8
    heights = []
    for i in frames:
        s.frame_set(i)
        heights.append((tip.matrix_world @ center).z)
    spans = [max(a)-min(a) for a in (heights[:61], heights[60:])]
    return spans[1]/spans[0], spans, heights

print('Source',measure()[:2])
lo,hi = 0.,.6
for _ in range(13):
    amount = (lo+hi)/2
    soften(amount)
    if measure()[0] > .54:
        lo = amount
    else:
        hi = amount
ratio, spans, native = measure()
print('Native',amount,ratio,spans)
assert abs(ratio-.54)<.0001
expected = snapshot()

def error(a,b):
    return max(abs(x-y) for u,v in zip(a,b) for x,y in zip(u,v))

for i in frames:
    for n,m in original[i].items():
        if n not in names or i<=64 or i>=116:
            assert error(m,expected[i][n]) == 0, (i,n)
s.frame_set(0)
bpy.ops.wm.save_as_mainfile(filepath=str(out/'result.blend'))
glb = out/'result.glb'
bpy.ops.export_scene.gltf(filepath=str(glb), export_format='GLB', export_yup=True,
    export_animations=True, export_animation_mode='ACTIONS', export_frame_range=True,
    export_frame_step=1, export_force_sampling=False, export_optimize_animation_size=False,
    export_anim_scene_split_object=False)

data = glb.read_bytes()
size = struct.unpack_from('<I',data,12)[0]
doc = json.loads(data[20:20+size])
clip, = doc['animations']
print('Channels',len(clip['channels']))
for sampler in clip['samplers']:
    a = doc['accessors'][sampler['input']]
    view = doc['bufferViews'][a['bufferView']]
    assert a['count']==121 and a['componentType']==5126
    times = struct.unpack_from('<121f',data,28+size+view.get('byteOffset',0)+a.get('byteOffset',0))
    assert max(abs(times[i]-i/60) for i in frames)<1e-6

# Reopen the actual GLB in an empty scene. Compare every local transform.
bpy.ops.wm.read_factory_settings(use_empty=True)
s = bpy.context.scene
s.render.fps = 60
bpy.ops.import_scene.gltf(filepath=str(glb))
actual = snapshot()
assert actual[0].keys()==expected[0].keys(),actual[0].keys()^expected[0].keys()
worst = max((error(m,actual[i][n]),n,i) for i in frames for n,m in expected[i].items())
print('Max transform error',worst)
assert worst[0]<3e-5  # Local translations reach 87 units before root scaling.
rotation_error = max(error(m.to_3x3(), actual[i][n].to_3x3()) for i in frames for n,m in expected[i].items())
print("Rotation error", rotation_error)
assert rotation_error < 3e-5
assert max(error(m,actual[120][n]) for n,m in actual[0].items())<3e-5
ratio,spans,z = measure()
print('GLB',ratio,spans,'max height error',max(map(lambda a,b:abs(a-b),native,z)))
for start in (0,60):
    segment=range(start,start+61)
    print('low/high',min(segment,key=z.__getitem__),max(segment,key=z.__getitem__))
assert abs(ratio-.54)<.0001
