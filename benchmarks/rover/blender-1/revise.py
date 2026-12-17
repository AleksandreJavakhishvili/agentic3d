import bpy as b
from pathlib import Path
root=Path.cwd()
b.ops.wm.open_mainfile(filepath=str(root/'first.blend'))
s=b.context.scene
helmet=b.data.objects['Helmet']
d=helmet.data
paint=d.materials[0].copy()
paint.name='Deep cobalt lacquer with ivory racing stripes'
d.materials[0]=paint
blue=(.006,.038,.407)
ivory=b.data.materials['Porcelain ivory'].node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value[:3]
# Map only the crown to the striped region. The rest samples solid blue.
uv=d.uv_layers.new(name='Roof paint')
for face in d.polygons:
 roof=face.normal.z>.12 and face.center.z>.44
 for j in face.loop_indices:
  x=d.vertices[d.loops[j].vertex_index].co.x
  uv.data[j].uv=(.5+x/3 if roof else .05,.5)
def srgb(c):
 return 12.92*c if c<.0031308 else 1.055*c**(1/2.4)-.055
row=[]
for i in range(1536):
 x=abs((i+.5)/512-1.5)
 color=ivory if .072<x<.188 else blue
 row.extend([srgb(c) for c in color]+[1.])
img=b.data.images.new('Cobalt and ivory paint',width=1536,height=8,alpha=False)
img.pixels.foreach_set(row*8)
img.update()
img.pack()
nt=paint.node_tree
tex=nt.nodes.new('ShaderNodeTexImage');tex.image=img;tex.location=(-520,260)
shader=nt.nodes['Principled BSDF']
shader.inputs['Base Color'].default_value=(*blue,1)
nt.links.new(tex.outputs['Color'],shader.inputs['Base Color'])
s.render.filepath=str(root/'revised.png')
b.ops.object.select_all(action='DESELECT')
for o in s.objects:
 if o.type in {'MESH','EMPTY'} and o.name!='Seamless studio sweep':o.select_set(True)
b.context.view_layer.objects.active=helmet
b.ops.wm.save_as_mainfile(filepath=str(root/'revised.blend'))
b.ops.render.render(write_still=True)
b.ops.export_scene.gltf(filepath=str(root/'revised.glb'),use_selection=True,export_apply=True)
