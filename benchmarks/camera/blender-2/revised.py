import bpy as b
from math import pi
from pathlib import Path
root=Path.cwd()
b.ops.wm.open_mainfile(filepath=str(root/'first.blend'))
s=b.context.scene
gold=b.data.materials['Satin platinum'].copy()
gold.name='Warm brushed gold'
p=gold.node_tree.nodes.get('Principled BSDF')
gold.diffuse_color=(.86,.485,.155,1)
p.inputs['Base Color'].default_value=gold.diffuse_color
p.inputs['Metallic'].default_value=.91
p.inputs['Roughness'].default_value=.335
p.inputs['Anisotropic'].default_value=.36
# Tangent along the length of the top plate
p.inputs['Tangent'].default_value=(1,0,0)
s.objects['Upper carriage'].data.materials[0]=gold
for name,z in [('Upper',.585),('Lower',.242)]:
 b.ops.mesh.primitive_uv_sphere_add(segments=48,ring_count=24,location=(2.61,-.929,z))
 o=b.context.object
 o.name=o.data.name=name+' gold corner rivet'
 o.scale=(.076,.033,.076)
 o.data.materials.append(gold)
 for face in o.data.polygons: face.use_smooth=True
for obj in s.objects:
 obj.select_set(obj.type=='MESH' and obj.name!='Studio sweep')
assert sum(o.select_get() for o in s.objects)==74
b.ops.export_scene.gltf(filepath=str(root/'revised.glb'),use_selection=True,export_apply=True)
s.render.filepath=str(root/'revised.png')
assert s.render.engine=='CYCLES' and s.cycles.device=='CPU' and s.cycles.samples==32 and s.cycles.use_denoising
assert s.render.resolution_x==s.render.resolution_y==512
b.context.preferences.filepaths.save_version=0
b.ops.wm.save_as_mainfile(filepath=str(root/'revised.blend'))
b.ops.render.render(write_still=True)
