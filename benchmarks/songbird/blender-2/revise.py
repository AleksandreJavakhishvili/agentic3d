import bpy as b, os
from mathutils import Vector
root=os.getcwd()
b.ops.wm.open_mainfile(filepath=os.path.join(root,'first.blend'))
s=b.context.scene
palette={}
for label in ('Port','Starboard'):
 for part,rgb in [('wing mantle',(.34,.008,.029)),('wing border',(.101,.002,.011)),('flight 0',(.164,.003,.019)),('flight 1',(.34,.008,.029)),('flight 2',(.465,.016,.044))]:
  wing=s.objects[label+' '+part]
  if rgb not in palette:
   a=wing.data.materials[0].copy()
   a.name='Cherry enamel • '+part
   a.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value=(*rgb,1)
   a.diffuse_color=(*rgb,1)
   palette[rgb]=a
  wing.data.materials[0]=palette[rgb]
b.context.view_layer.update()
wing=s.objects['Port wing mantle'].evaluated_get(b.context.evaluated_depsgraph_get())
for i,(x,z) in enumerate([(-.555,1.76),(-.426,1.616),(-.249,1.535)]):
 hit,p,n,j=wing.ray_cast(Vector((x,-3,z)),Vector((0,1,0)))
 assert hit and n.y<0
 dot=s.objects['Port gold fleck '+str(i)]
 dot.name=dot.data.name='Port cream inlay '+str(i+1)
 dot.data.materials[0]=b.data.materials['Vanilla porcelain']
 dot.scale=(.059,.059,.024)
 dot.rotation_euler=n.to_track_quat('Z','Y').to_euler()
 dot.location=p-n*.009
path=os.path.join(root,'revised')
s.render.filepath=path+'.png'
b.ops.wm.save_as_mainfile(filepath=path+'.blend')
b.ops.render.render(write_still=True)
for o in s.objects:o.select_set(o.type=='MESH' and o.name!='Plinth')
b.ops.export_scene.gltf(filepath=path+'.glb',use_selection=True,export_apply=True)
