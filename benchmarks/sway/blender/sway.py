"""Run with Blender 4.5.3 -b --factory-startup -P sway.py."""
from pathlib import Path
from math import sin, cos, acos, pi, sqrt, radians
import json, struct
import bpy
from mathutils import Vector, Quaternion

base = Path(__file__).resolve().parent
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=str(base/'start.glb'))
scene = bpy.context.scene
scene.render.fps = 24
scene.frame_start, scene.frame_end = 0,48
objects = bpy.data.objects
root = objects['Side step']
rest = {o.name:o.location.copy() for o in root.children}
# The imported root maps millimetres to metres. Work in world-oriented mm.
up = Vector((0,-1,0))
front = Vector((0,0,-1))
def control(name,parent,location):
    obj = objects.new(name,None)
    scene.collection.objects.link(obj)
    obj.parent = parent
    obj.location = location
    obj.rotation_mode = 'QUATERNION'
    obj.empty_display_type = 'CIRCLE'
    obj.empty_display_size = 28
    return obj

torso = control('Sway',root,rest['body'])
look = control('Look',torso,rest['head']-rest['body'])
for name,pos in rest.items():
    if name.endswith(('Boot','Sole','Ankle','Knee','Shin','Thigh')):
        continue
    pivot = 'head' if name in ('head','glass') or name.endswith(('Eye','Ear')) else 'body'
    objects[name].parent = look if pivot=='head' else torso
    objects[name].location = pos-rest[pivot]

def key(obj,prop,value):
    setattr(obj,prop,value)
    obj.keyframe_insert(data_path=prop,frame=i)

# Ease the bend angle itself to avoid a knee velocity cusp at full extension.
bend = acos(sqrt(78**2+30**2+12**2)/120)
for i in range(49):
    u = sin(pi*(i%24)/24)**2
    side = -1 if i<24 else 1
    x = side*30*u
    y = 12*u*u
    height = sqrt((120*cos(bend*u))**2-x*x-y*y)
    shift = Vector((x,120-height,y))
    key(torso,'location',rest['body']+shift)
    key(look,'rotation_quaternion',Quaternion(up,radians(side*20*u)))
    for leg in ('left','right'):
        ankle = rest[leg+'Ankle']
        hip = rest[leg+'Hip']+shift
        axis = (hip-ankle).normalized()
        pole = (front-axis*axis.dot(front)).normalized()
        knee = (hip+ankle)/2 + pole*(60*sin(bend*u))
        key(objects[leg+'Knee'],'location',knee)
        for part,a,b in [('Shin',ankle,knee),('Thigh',knee,hip)]:
            link = objects[leg+part]
            key(link,'location',(a+b)/2)
            key(link,'rotation_quaternion',up.rotation_difference(b-a))

for action in bpy.data.actions:
    for curve in action.fcurves:
        for point in curve.keyframe_points:
            point.interpolation = 'LINEAR'
for i,label in enumerate(['Stand','Left','Rise','Right','Loop']):
    scene.timeline_markers.new(label,frame=12*i)
scene.frame_set(0)
for area in bpy.context.screen.areas:
    if area.type=='VIEW_3D':
        view = area.spaces.active
        view.overlay.show_extras=False
        view.shading.color_type='MATERIAL'
        view.region_3d.view_location=(0,0,.19)
        view.region_3d.view_distance=.72
        view.region_3d.view_rotation=Quaternion((1,0,0),radians(83))
bpy.ops.object.select_all(action='DESELECT')
bpy.context.preferences.filepaths.save_version=0
bpy.ops.wm.save_as_mainfile(filepath=str(base/'result.blend'))
out = base/'result.glb'
bpy.ops.export_scene.gltf(filepath=str(out),export_animation_mode='SCENE',
    export_anim_scene_split_object=False,export_force_sampling=True,
    export_optimize_animation_size=False,export_frame_step=1,export_frame_range=True)

data = out.read_bytes()
doc = json.loads(data[20:20+struct.unpack_from('<I',data,12)[0]])
anim, = doc['animations']
for sampler in anim['samplers']:
    times = doc['accessors'][sampler['input']]
    assert times['count']==49 and times['min']==[0] and times['max']==[2]
print('samples',set(doc['accessors'][s['input']]['count'] for s in anim['samplers']))
# Reimport the actual export and check endpoint coincidence at 1/8 frame.
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps=24
bpy.ops.import_scene.gltf(filepath=str(out))
def position(name):
    return bpy.data.objects[name].matrix_world.translation*1000
worst = 0
for step in range(385):
    scene.frame_set(step//8,subframe=(step%8)/8)
    if step%96==0:
        print(step,position('body'),position('head'),bpy.data.objects['head'].matrix_world.to_euler().z)
    for leg in ('left','right'):
        for link,a,b in [('Shin','Ankle','Knee'),('Thigh','Knee','Hip')]:
            obj = bpy.data.objects[leg+link]
            v = obj.matrix_world.to_3x3()@up*500
            center = position(obj.name)
            worst=max(worst,(center-v-position(leg+a)).length,(center+v-position(leg+b)).length)
print('worst error mm',worst)
assert worst<.5
