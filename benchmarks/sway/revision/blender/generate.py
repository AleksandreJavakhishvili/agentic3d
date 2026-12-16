"""Run Blender 4.5.3 -b --factory-startup start.blend --python-exit-code 1 -P generate.py"""
import json
import math
import struct
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector

folder = Path(__file__).resolve().parent
scene = bpy.context.scene
objects = scene.objects
sides = ('left', 'right')
scene.frame_set(0)
# Preserve the source's lateral timing and the complete Look action.
sway = objects['Sway']
weights = [abs(sway.animation_data.action.fcurves.find('location', index=0).evaluate(i))/30
           for i in range(49)]
for name in ['Sway'] + [s+p for s in sides for p in ('Knee','Thigh','Shin')]:
    objects[name].animation_data_clear()

def place(name, position, frame, direction=None):
    obj = objects[name]
    obj.location = position
    obj.keyframe_insert('location', frame=frame)
    if direction is not None:
        obj.rotation_quaternion = Vector((0,1,0)).rotation_difference(direction.normalized())
        obj.keyframe_insert('rotation_quaternion', frame=frame)

# Native millimetres under Side step map (x,y,z) to world (x,z,-y).
forward = Vector((0,0,-1))
for frame, u in enumerate(weights):
    dx, drop = (-36,54) if frame < 24 else (24,30)
    center = Vector((dx*u, -200+drop*u*u, 12*u*u))
    place('Sway', center, frame)
    for side in sides:
        hip = center + objects[side+'Hip'].location
        ankle = objects[side+'Ankle'].location
        axis = hip - ankle
        # Intersect two 60 mm spheres, choosing the forward point on the circle.
        pole = (forward - forward.project(axis)).normalized()
        knee = (hip+ankle)/2 + pole*math.sqrt(max(0,3600-axis.length_squared/4))
        place(side+'Knee', knee, frame)
        for part, top, bottom in [('Thigh',hip,knee), ('Shin',knee,ankle)]:
            place(side+part, (top+bottom)/2, frame, bottom-top)

for obj in objects:
    if obj.animation_data and obj != objects['Look']:
        for curve in obj.animation_data.action.fcurves:
            for key in curve.keyframe_points:
                key.interpolation = 'LINEAR'
scene.frame_set(0)
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(filepath=str(folder/'result.blend'))
glb = folder/'result.glb'
bpy.ops.export_scene.gltf(filepath=str(glb), export_format='GLB',
    export_animation_mode='ACTIVE_ACTIONS', export_frame_range=True, export_frame_step=1,
    export_force_sampling=True, export_optimize_animation_size=False, export_yup=True)

# Independent playback of the exported GLB. LINEAR quaternion tracks use SLERP.
raw = glb.read_bytes()
end = 20 + struct.unpack_from('<I', raw, 12)[0]
doc = json.loads(raw[20:end])
clip, = doc['animations']
times = np.arange(961)/480

def read(index):
    a = doc['accessors'][index]
    view = doc['bufferViews'][a['bufferView']]
    assert a['componentType'] == 5126 and 'byteStride' not in view
    offset = end+8+view.get('byteOffset',0)+a.get('byteOffset',0)
    size = {'SCALAR':1,'VEC3':3,'VEC4':4}[a['type']]
    return np.frombuffer(raw,'<f4',size*a['count'],offset).astype(float).reshape(-1,size)

def unit(v):
    return v/np.linalg.norm(v,axis=1,keepdims=True)

tracks = {}
for ch in clip['channels']:
    sampler = clip['samplers'][ch['sampler']]
    assert sampler.get('interpolation','LINEAR') == 'LINEAR'
    t = read(sampler['input']).ravel()
    assert len(t)==49 and np.max(abs(t-np.arange(49)/24)) < 1e-7
    v = read(sampler['output'])
    i = np.clip(np.searchsorted(t,times)-1,0,47)
    u = ((times-t[i])/(t[i+1]-t[i]))[:,None]
    a,b = v[i],v[i+1]
    path = ch['target']['path']
    if path == 'rotation':
        a,b = unit(a),unit(b)
        dot = (a*b).sum(axis=1,keepdims=True)
        b = np.where(dot<0,-b,b)
        angle = np.arccos(np.clip(abs(dot),0,1))/np.pi
        val = unit(a*(1-u)*np.sinc((1-u)*angle)+b*u*np.sinc(u*angle))
    else:
        val = a*(1-u)+b*u
    tracks[ch['target']['node'],path] = val

world = {}
def visit(idx, parent):
    node = doc['nodes'][idx]
    assert 'matrix' not in node
    def field(key, default):
        return np.broadcast_to(tracks.get((idx,key),node.get(key,default)),(len(times),len(default)))
    x,y,z,w = unit(field('rotation',[0,0,0,1])).T
    mat = np.tile(np.eye(4),(len(times),1,1))
    mat[:,:3,:3] = np.array([
        [1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],
        [2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],
        [2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]]).transpose(2,0,1)
    mat[:,:3,:3] *= field('scale',[1,1,1])[:,None,:]
    mat[:,:3,3] = field('translation',[0,0,0])
    world[node['name']] = parent @ mat
    for child in node.get('children',[]):
        visit(child,world[node['name']])

# glTF Y up in metres to Blender Z up in mm
for root in doc['scenes'][doc.get('scene',0)]['nodes']:
    visit(root,np.array([[1000,0,0,0],[0,0,-1000,0],[0,1000,0,0],[0,0,0,1]]))

def pos(name):
    return world[name][:,:3,3]

def worst(delta):
    return np.linalg.norm(delta,axis=-1).max()

# Check origins and all basis vectors for drift and closure.
loop = max(worst((m[-1]-m[0]).T) for m in world.values())
drift = max(worst((m-m[0]).transpose(0,2,1)) for side in sides
            for p in ('Boot','Sole','Ankle') for m in [world[side+p]])
targets = [[0,0,200],[-36,12,146],[0,0,200],[24,12,170],[0,0,200]]
body = worst(pos('body')[::240]-targets)
look = world['Look'][::240]
yaw = max(abs(np.degrees(np.arctan2(look[:,1,0],look[:,0,0]))-[0,-20,0,20,0]))
print(f'480 Hz: loop {loop:.9f}, planted drift {drift:.9f}, body {body:.9f} mm, yaw {yaw:.8f} deg')
assert max(loop,drift,body)<0.5 and yaw<0.01
for side in sides:
    for part,top,bottom in [('Thigh','Hip','Knee'),('Shin','Knee','Ankle')]:
        link = world[side+part]
        for sign,joint in [(1,top),(-1,bottom)]:
            err = np.linalg.norm(link[:,:3,3]+sign*0.5*link[:,:3,2]-pos(side+joint),axis=1)
            print(f'{side}{part} to {joint}: {err.max():.8f} mm at {times[err.argmax()]:.6f}s')
            assert err.max()<0.5
