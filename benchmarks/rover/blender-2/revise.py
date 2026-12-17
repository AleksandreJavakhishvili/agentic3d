import bpy as b, os
from mathutils import Vector
root=os.getcwd()
def path(name):return os.path.join(root,name)
b.ops.wm.open_mainfile(filepath=path('first.blend'))
S=b.context.scene
shell=b.data.objects['Coral shell']
blue=shell.data.materials[0].copy()
blue.name='Deep cobalt lacquer'
c=tuple(((v/255+.055)/1.055)**2.4 for v in (14,49,166))+(1,)
blue.diffuse_color=c
blue.node_tree.nodes.get('Principled BSDF').inputs['Base Color'].default_value=c
shell.data.materials[0]=blue
shell.name='Cobalt shell'
shell.data.name=shell.name
# Follow actual beveled roof from front lip to rear lip.
mesh=shell.evaluated_get(b.context.evaluated_depsgraph_get()).data
profile=[]
for edge in mesh.edges:
    a,d=[mesh.vertices[i].co for i in edge.vertices]
    if min(a.x,d.x)<-.22 and max(a.x,d.x)>.22 and a.z>.40:
        profile.append(Vector((0,a.y,a.z)))
profile.sort(key=lambda p:p.y)
print('Roof rows',len(profile))
assert len(profile)>=4
for x,label in [(-.126,'Left'),(.126,'Right')]:
    vs=[]
    for i,p in enumerate(profile):
        tangent=profile[min(i+1,len(profile)-1)]-profile[max(0,i-1)]
        normal=Vector((1,0,0)).cross(tangent).normalized()
        for dx in (-.065,.065):
            vs.append(p+normal*.0015+Vector((x+dx,0,0)))
    name=label+' ivory roof stripe'
    data=b.data.meshes.new(name)
    data.from_pydata(vs,[],[(i,i+1,i+3,i+2) for i in range(0,len(vs)-2,2)])
    for poly in data.polygons:poly.use_smooth=True
    o=b.data.objects.new(name,data)
    S.collection.objects.link(o)
    o.parent=shell
    data.materials.append(b.data.materials['Porcelain ivory'])
    solid=o.modifiers.new('Paint layer','SOLIDIFY')
    solid.thickness=.0025
    solid.offset=-1
b.ops.object.select_all(action='DESELECT')
for o in S.objects:
    if o.name!='Cyclorama' and o.type in {'MESH','EMPTY'}:o.select_set(True)
S.render.filepath=path('revised.png')
b.context.preferences.filepaths.save_version=0
b.ops.export_scene.gltf(filepath=path('revised.glb'),export_format='GLB',use_selection=True,export_apply=True)
b.ops.wm.save_as_mainfile(filepath=path('revised.blend'))
b.ops.render.render(write_still=True)
