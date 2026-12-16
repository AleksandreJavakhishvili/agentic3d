"""Run with Blender 4.5.3 -b --factory-startup --python-exit-code 1 -P generate.py"""
from pathlib import Path
import json
import struct
import bpy
import numpy as np
from mathutils import Quaternion, Vector

HERE = Path(__file__).resolve().parent
SOURCE = HERE / '../../agentic3d/result.glb'
OUTPUT = HERE / 'result.glb'
SIDES = ('left', 'right')
Z = np.array([0., 0., 1.])
FORWARD = np.array([0., -1., 0.])


def load(path):
    data = bytearray(path.read_bytes())
    size, = struct.unpack_from('<I', data, 12)
    doc = json.loads(data[20:20+size])
    clip, = doc['animations']
    nodes = {node['name']: node for node in doc['nodes']}

    def view(index):
        acc = doc['accessors'][index]
        buf = doc['bufferViews'][acc['bufferView']]
        assert acc['componentType'] == 5126 and acc['count'] == 49
        width = {'SCALAR': 1, 'VEC3': 3, 'VEC4': 4}[acc['type']]
        offset = 28 + size + buf.get('byteOffset', 0) + acc.get('byteOffset', 0)
        return np.ndarray((49, width), '<f4', data, offset,
                          strides=(buf.get('byteStride', width*4), 4))

    pos, rot = {}, {}
    for channel in clip['channels']:
        sampler = clip['samplers'][channel['sampler']]
        assert sampler.get('interpolation', 'LINEAR') == 'LINEAR'
        assert np.array_equal(view(sampler['input'])[:, 0], (np.arange(49)/24).astype('f4'))
        target = channel['target']
        tracks = {'translation': pos, 'rotation': rot}[target['path']]
        tracks[doc['nodes'][target['node']]['name']] = view(sampler['output'])
    return data, nodes, pos, rot


def generate():
    # Keep the original container, including all meshes, materials and timing.
    # Children of the root use millimetres and Z up before its glTF conversion.
    data, nodes, pos, rot = load(SOURCE)
    rest = pos['body'][0].astype(float)
    for f in range(25, 48):
        shift = -0.30 * (pos['body'][f] - rest)
        for name, track in pos.items():
            if not name.endswith(('Knee', 'Thigh', 'Shin')):
                track[f] = track[f] + shift
        for side in SIDES:
            hip = pos[side+'Hip'][f].astype(float)
            ankle = np.array(nodes[side+'Ankle']['translation'], float)
            axis = hip - ankle
            distance = np.linalg.norm(axis)
            assert 0 < distance <= 120
            axis /= distance
            pole = FORWARD - axis * (axis @ FORWARD)
            radius = np.sqrt(60**2 - (distance/2)**2)
            knee = (hip + ankle)/2 + radius * pole/np.linalg.norm(pole)
            pos[side+'Knee'][f] = knee
            for part, top, bottom in [('Thigh', hip, knee), ('Shin', knee, ankle)]:
                name = side + part
                pos[name][f] = (top + bottom)/2
                # Shortest rotation from local +Z, in glTF xyzw order.
                direction = (top - bottom)/60
                q = np.r_[np.cross(Z, direction), 1 + direction[2]]
                rot[name][f] = q / np.linalg.norm(q)
    OUTPUT.write_bytes(data)


def verify():
    original, old_nodes, p0, r0 = load(SOURCE)
    data, nodes, p, r = load(OUTPUT)
    assert nodes == old_nodes
    delta = p['body'].astype(float) - p0['body']
    expected = p0['body'].astype(float)
    expected[24:] = expected[0] + .70 * (expected[24:] - expected[0])
    error = np.linalg.norm(p['body'] - expected, axis=1).max()
    assert error < .1 and np.linalg.norm(p['body'][36] - [21, 8.4, 170.6]) < .1
    for name, track in p.items():
        if not name.endswith(('Knee', 'Thigh', 'Shin')):
            assert np.max(np.abs(track - p0[name] - delta)) < .0001
    for name, track in r.items():
        if not name.endswith(('Thigh', 'Shin')):
            assert np.array_equal(track, r0[name])
    # Restore tracks in memory to compare every other byte with the input.
    for tracks, old in [(p, p0), (r, r0)]:
        for name, track in tracks.items():
            assert np.array_equal(track[:25], old[name][:25])
            assert np.allclose(track[0], track[-1], atol=1e-6)
    worst_key = worst_bound = 0.
    for side in SIDES:
        hip, knee = p[side+'Hip'], p[side+'Knee']
        ankle = np.tile(nodes[side+'Ankle']['translation'], (49, 1))
        assert np.all(knee[:, 1] <= (hip[:, 1]+ankle[:, 1])/2 + .0001)
        for part, top, bottom in [('Thigh', hip, knee), ('Shin', knee, ankle)]:
            name = side + part
            assert nodes[name]['scale'][2] == 60
            q = r[name].astype(float)
            q /= np.linalg.norm(q, axis=1)[:, None]
            offsets = np.array([Quaternion((w,x,y,z)) @ Vector((0,0,30))
                                for x,y,z,w in q])
            angle = 2*np.arccos(np.clip(abs((q[1:]*q[:-1]).sum(axis=1)), 0, 1))
            for sign, joint in [(1, top), (-1, bottom)]:
                errors = np.linalg.norm(p[name] + sign*offsets - joint, axis=1)
                # Centers and joints interpolate linearly. SLERP rotates a
                # 30 mm vector with second derivative bounded by 30*angle^2
                # on a unit interval. Linear interpolation error is <= M/8.
                bound = np.maximum(errors[1:], errors[:-1]) + 30*angle**2/8
                worst_key = max(worst_key, errors.max())
                worst_bound = max(worst_bound, bound.max())
    assert worst_bound < .5
    print('Body max mm', error, 'frame 36', p['body'][36])
    print('Link max keyed mm', worst_key, 'continuous upper bound mm', worst_bound)
    for tracks, old in [(p, p0), (r, r0)]:
        for name, track in tracks.items():
            track[25:48] = old[name][25:48]
    assert data == original
    return expected


def native(expected):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.fps = 24
    scene.frame_start, scene.frame_end = 0, 48
    scene.unit_settings.length_unit = 'MILLIMETERS'
    bpy.ops.import_scene.gltf(filepath=str(OUTPUT))
    for f in range(49):
        scene.frame_set(f)
        center = scene.objects['body'].matrix_world.translation * 1000
        assert np.linalg.norm(np.array(center) - expected[f]) < .1
    scene.frame_set(36)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(HERE / 'result.blend'))


generate()
native(verify())
