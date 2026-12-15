import bpy as b, math, os
from math import pi, sin, cos, sqrt, radians
from mathutils import Vector, Matrix
b.ops.wm.read_factory_settings(use_empty=True)
S=b.context.scene
S.render.engine='CYCLES'
S.cycles.samples=64
S.cycles.use_denoising=True
S.cycles.max_bounces=6
try:
    prefs=b.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type='METAL'
    prefs.refresh_devices()
    for dev in prefs.devices: dev.use=dev.type=='METAL'
    if any(d.use for d in prefs.devices): S.cycles.device='GPU'
except Exception: pass
S.render.resolution_x=S.render.resolution_y=1024
S.render.resolution_percentage=100
S.render.image_settings.file_format='PNG'
S.view_settings.view_transform='AgX'
S.view_settings.look='AgX - Medium High Contrast'
root=os.path.dirname(os.path.abspath(__file__))
S.render.filepath=os.path.join(root,'result.png')
def material(name,col,metal=0,rough=.4,grain=False):
    m=b.data.materials.new(name)
    m.diffuse_color=(*col,1)
    m.use_nodes=True
    n=m.node_tree.nodes
    link=m.node_tree.links.new
    p=n.get('Principled BSDF')
    for key,v in [('Base Color',(*col,1)),('Metallic',metal),('Roughness',rough)]: p.inputs[key].default_value=v
    if grain:
        tex=n.new('ShaderNodeTexCoord')
        noise=n.new('ShaderNodeTexNoise')
        noise.inputs['Scale'].default_value=135
        noise.inputs['Detail'].default_value=3
        link(tex.outputs['Object'],noise.inputs[0])
        bump=n.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value=.29
        bump.inputs['Distance'].default_value=.005
        link(noise.outputs[0],bump.inputs['Height'])
        link(bump.outputs[0],p.inputs['Normal'])
        p.inputs['Sheen Weight'].default_value=.12
    return m
hide=material('Forest green nappa',(.009,.046,.024),0,.43,True)
welt=material('Edge leather',(.016,.076,.041),0,.36,True)
cloth=material('Acoustic cloth',(.004,.015,.009),0,.83,True)
green=material('Forest green anodised aluminium',(.016,.105,.055),.78,.29)
black=material('Recess',(.004,.008,.015),.15,.38)
silver=material('Pearl silver',(.56,.62,.69),.86,.31)
edge=material('Diamond cut',(.74,.81,.88),.96,.16)
gold=material('Champagne gold',(.93,.705,.406),.85,.24)
face=material('Spun titanium',(.32,.396,.49),.9,.34)
n=face.node_tree.nodes
link=face.node_tree.links.new
p=n.get('Principled BSDF')
p.inputs['Anisotropic'].default_value= .89
t=n.new('ShaderNodeTangent')
t.direction_type='RADIAL'
t.axis='X'
link(t.outputs[0],p.inputs['Tangent'])
wave=n.new('ShaderNodeTexWave')
wave.wave_type='RINGS'
wave.rings_direction='X'
wave.inputs['Scale'].default_value=68
link(n.new('ShaderNodeTexCoord').outputs['Object'],wave.inputs[0])
mapr=n.new('ShaderNodeMapRange')
mapr.inputs[3].default_value=.225
mapr.inputs[4].default_value=.368
link(wave.outputs[0],mapr.inputs[0])
link(mapr.outputs[0],p.inputs['Roughness'])
floor=material('Warm grey',(.57,.547,.515),0,.8)
M=Matrix.Identity(4)
def finish(o,m,bev=0):
    o.matrix_world=M@o.matrix_world
    o.data.materials.append(m)
    for f in o.data.polygons: f.use_smooth=True
    if bev:
        mod=o.modifiers.new('Edge radii','BEVEL')
        mod.width=bev
        mod.segments=5
        mod.harden_normals=True
        o.modifiers.new('Weighted normals','WEIGHTED_NORMAL')
    return o
def mesh(name,rows,m,loop=False,bev=0):
    k=len(rows[0]); l=len(rows)
    faces=[]
    for i in range(l if loop else l-1):
        a=i*k; c=((i+1)%l)*k
        for j in range(k):
            h=(j+1)%k
            faces.append((a+j,a+h,c+h,c+j))
    if not loop: faces.extend([tuple(reversed(range(k))),tuple(range((l-1)*k,l*k))])
    data=b.data.meshes.new(name)
    data.from_pydata([v for r in rows for v in r],[],faces)
    data.update()
    o=b.data.objects.new(name,data)
    S.collection.objects.link(o)
    return finish(o,m,bev)
def turn(name,prof,m,loop=False):
    return mesh(name,[[(x,r*cos(i*pi/112),r*sin(i*pi/112)) for i in range(224)] for x,r in prof],m,loop)
def ring(name,x,r,w,m):
    turn(name,[(x+w*cos(i*pi/10),r+w*sin(i*pi/10)) for i in range(20)],m,True)
def cyl(name,loc,r,d,m,bevel,rot=(0,0,0)):
    b.ops.mesh.primitive_cylinder_add(vertices=96,radius=r,depth=d,location=loc,rotation=rot)
    o=b.context.object;o.name=name
    return finish(o,m,bevel)
def box(name,loc,dims,m,bevel,rot=(0,0,0)):
    b.ops.mesh.primitive_cube_add(location=loc,rotation=rot)
    o=b.context.object;o.name=name
    for v in o.data.vertices:
        for i in range(3): v.co[i]*=dims[i]/2
    return finish(o,m,bevel)
def power(x,e): return math.copysign(abs(x)**e,x)
def section(w,h,e=.48):
    return [(w*power(cos(i*pi/24),e),h*power(sin(i*pi/24),e)) for i in range(48)]
a=radians(13)
cx=1.58
cz=1.22*cos(a)+.156*sin(a)
for s in [1,-1]:
    M=Matrix.Translation((s*cx,0,cz))@Matrix.Rotation(0 if s==1 else pi,4,'Z')@Matrix.Rotation(a,4,'Y')
    turn('Memory foam', [(-.12,.79),(-.15,.685),(-.24,.625),(-.41,.604),(-.6,.631),(-.716,.696),(-.771,.785),(-.781,.914),(-.747,1.035),(-.68,1.119),(-.56,1.17),(-.39,1.186),(-.24,1.176),(-.166,1.143),(-.12,1.08)],hide,True)
    ring('Rolled seam',-.53,1.173,.014,welt)
    ring('Seam',-.215,1.166,.012,hide)
    cyl('Driver screen',(-.186,0,0),.79,.06,cloth,.02,(0,pi/2,0))
    cyl('Cushion mount',(-.114,0,0),1.154,.108,black,.025,(0,pi/2,0))
    turn('Housing',[(-.083,1.12),(-.07,1.178),(-.042,1.21),(-.008,1.22),(.156,1.22),(.206,1.204),(.28,1.164),(.36,1.103),(.427,1.028),(.46,.966),(.47,.91)],green)
    ring('Reveal',-.031,1.211,.009,silver)
    ring('Shell split',.163,1.216,.008,black)
    ring('Polished lip',.397,1.059,.014,edge)
    turn('Bezel',[(.41,1.042),(.435,1.036),(.475,1.004),(.51,.953),(.52,.917),(.508,.88)],silver)
    ring('Chamfer',.515,.918,.009,edge)
    cyl('Isolation gasket',(.506,0,0),.903,.038,black,.01,(0,pi/2,0))
    ring('Gold inlay',.523,.876,.012,gold)
    turn('Radial brushed disc',[(.518,.84),(.532,.857),(.551,.851),(.563,.834),(.564,.815),(.564,.05)],face)
    ring('Turned rim',.553,.846,.006,edge)
    # Bridge follows the upper half of the cup and terminates on two pivot pins.
    rows=[]
    for i in range(97):
        u=i*pi/96
        rows.append([(.063+x,(1.303+y)*cos(u),(1.303+y)*sin(u)+.025) for x,y in section(.123+.055*sin(u)**8,.065)])
    mesh('Forged wishbone',rows,silver)
    for j in [-1,1]:
        def pin(name,y,r,d,m,bv):
            cyl(name,(.063,j*y,.025),r,d,m,bv,(pi/2,0,0))
        pin('Bearing',1.221,.133,.084,black,.015)
        pin('Swivel',1.309,.158,.15,silver,.03)
        pin('Pivot recess',1.385,.111,.012,green,.005)
        pin('Pivot cap',1.397,.088,.022,edge,.008)
        pin('Gold centre',1.412,.047,.016,gold,.006)
    box('Slider shoe',(.063,0,1.398),(.337,.616,.195),silver,.062)
    box('Insulator',(.063,0,1.496),(.269,.51,.046),black,.02)
    box('Telescoping rail',(.063,0,1.643),(.206,.446,.316),edge,.044)
    box('Band ferrule',(.063,0,1.84),(.35,.688,.27),green,.069)
    box('Ferrule inlay',(.063,0,1.79),(.356,.695,.029),gold,.014)
    if s==1:
        for i,u in enumerate([.38,.61,.83]):
            def button(name,r,dims,m,bv):
                box(name,(.061,-r*cos(u),-r*sin(u)),dims,m,bv,(u,0,0))
            length=.231 if i==0 else .173
            button('Button well',1.218,(.162,.038,length+.03),black,.018)
            button('Tactile key',1.24,(.115,.072,length),gold if i==0 else silver,.032)
            if i==0:
                for k in range(-2,3):
                    box('Grip',(.061,-1.276*cos(u)-k*.03*sin(u),-1.276*sin(u)+k*.03*cos(u)),(.069,.009,.012),gold,.004,(u,0,0))
M=Matrix.Identity(4)
# Elliptical crown with tangent ends
bx=cx+.063*cos(a)+1.875*sin(a)
bz=cz-.063*sin(a)+1.875*cos(a)
R=bx/cos(a)
def arc(u,depth,y):
    return ((R+depth)*sin(u),y,bz+R*sin(a)+(R+depth)*cos(u))
def strap(name,profile,m):
    rows=[]
    for i in range(161):
        u=(pi/2+a)*(i/80-1)
        f=sin(pi*i/160)**.65
        rows.append([arc(u,d,y) for d,y in profile(f)])
    mesh(name,rows[::-1],m)
strap('Padded arch',lambda f:section(.305+.15*f,.14+.081*f,.58),hide)
for j in [-1,1]:
    strap('Bound edge',lambda f:[(.014+x,j*(.301+.15*f)+y) for x,y in section(.014,.013,1)],welt)
# Ground the rigid assembly using the actual evaluated cup surfaces.
product=list(S.objects)
def heights(objects):
    graph=b.context.evaluated_depsgraph_get()
    for obj in objects:
        ev=obj.evaluated_get(graph)
        matrix=ev.matrix_world
        for v in ev.data.vertices:
            yield (matrix @ v.co).z

bottom=min(heights(product))
for obj in product:
    obj.location.z-=bottom
b.context.view_layer.update()
for side in (-1,1):
    contact=min(heights(o for o in product if side*o.location.x>0))
    print('Cup',side,'floor gap',contact)
    assert abs(contact)<1e-6
height=max(heights(product))
b.ops.mesh.primitive_plane_add(size=200)
finish(b.context.object,floor)
S.world=b.data.worlds.new('Soft studio')
S.world.use_nodes=True
S.world.node_tree.nodes['Background'].inputs[0].default_value=(.53,.57,.66,1)
S.world.node_tree.nodes['Background'].inputs[1].default_value=.68
def aim(o,target): o.rotation_euler=(Vector(target)-o.location).to_track_quat('-Z','Y').to_euler()
def light(name,loc,w,h,power,color,target=(0,0,2.6)):
    data=b.data.lights.new(name,'AREA')
    data.shape='RECTANGLE';data.size=w;data.size_y=h
    data.energy=power;data.color=color
    o=b.data.objects.new(name,data);S.collection.objects.link(o);o.location=loc;aim(o,target)
light('Silk',(-3,-4,8),5,4,800,(1,.93,.84))
light('Strip',(5,1,6),2,6,570,(.83,.91,1))
light('Rim',(-3,4,6),3,4,660,(1,.95,.88))
light('Front',(2,-6,3),3,5,225,(.88,.93,1))
light('Backdrop wash',(-7,8,8),13,13,2100,(1,.96,.9),(-7,8,0))
light('Metal highlight',(4.6,5,2.3),.65,4,320,(1,.97,.94),(2,0,1))
b.ops.object.camera_add(location=(10,-11,6.9))
cam=b.context.object;S.camera=cam
aim(cam,(0,0,2.99))
cam.data.lens=72
b.context.preferences.filepaths.save_version=0
b.ops.wm.save_as_mainfile(filepath=os.path.join(root,'scene.blend'))
# Scale only for export, preserving the original studio units and framing.
b.ops.object.select_all(action='DESELECT')
scale=.2/height
originals=[o.matrix_world.copy() for o in product]
try:
    for o,matrix in zip(product,originals):
        o.select_set(True)
        o.matrix_world=Matrix.Scale(scale,4) @ matrix
    b.context.view_layer.update()
    b.ops.export_scene.gltf(filepath=os.path.join(root,'product.glb'),export_format='GLB',
                            use_selection=True,export_apply=True,export_yup=True)
finally:
    for o,matrix in zip(product,originals):
        o.matrix_world=matrix
    b.context.view_layer.update()
b.ops.render.render(write_still=True)

# Round-trip the delivered file in an empty scene after saving and rendering.
count=len(product)
b.ops.wm.read_factory_settings(use_empty=True)
b.ops.import_scene.gltf(filepath=os.path.join(root,'product.glb'))
objects=list(b.context.scene.objects)
assert len(objects)==count and all(o.type=='MESH' and o.active_material for o in objects)
assert all(o.active_material.name!='Warm grey' for o in objects)
low,high=min(heights(objects)),max(heights(objects))
print('GLB meshes',count,'height (m)',high-low,'base (m)',low)
assert abs(high-low-.2)<.002 and abs(low)<1e-6
