"""Prepare a Blender benchmark handoff from the common delivery."""
from pathlib import Path
import bpy
here = Path(__file__).resolve().parent
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 60
scene.frame_start = 0
scene.frame_end = 120
bpy.ops.import_scene.gltf(filepath=str(here.parent / 'repeat/agentic3d/result.glb'))
scene.frame_set(0)
for obj in scene.objects:
    if obj.name in ('armR','elbowR','handR','tip','baton') or obj.name.startswith(('armR ', 'elbowR ', 'handR ')):
        print(obj.name, obj.parent.name if obj.parent else None, bool(obj.animation_data))
bpy.context.preferences.filepaths.save_version = 0
bpy.ops.wm.save_as_mainfile(filepath=str(here / 'source.blend'))
