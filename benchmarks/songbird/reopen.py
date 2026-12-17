"""Check saved Blender scenes without executing text blocks or rendering."""
import json
import bpy

scene = bpy.context.scene
def transform(item):
    return [round(v, 6) for row in item.matrix_world for v in row]

camera = scene.camera
info = {
    "camera": transform(camera),
    "scale": camera.data.ortho_scale,
    "lights": sorted((transform(obj), obj.data.energy, list(obj.data.color))
                     for obj in scene.objects if obj.type == 'LIGHT'),
    "meshes": sum(obj.type == 'MESH' for obj in scene.objects),
    "samples": scene.cycles.samples,
}
print("BIRD_CHECK", json.dumps(info))
