import bpy as b, math, os
from mathutils import Vector
from math import pi,sin,cos
S=b.context.scene
b.ops.object.select_all(action='SELECT')
b.ops.object.delete(use_global=False)
def mat(name,h,metal=0,rough=.32,glow=0):
    m=b.data.materials.new(name)
    m.use_nodes=True
    c=tuple(((v/255+.055)/1.055)**2.4 for v in bytes.fromhex(h))+(1,)
    m.diffuse_color=c
    p=m.node_tree.nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value=c
    p.inputs['Metallic'].default_value=metal
    p.inputs['Roughness'].default_value=rough
    if glow:
        p.inputs['Emission Color'].default_value=c
        p.inputs['Emission Strength'].default_value=glow
    return m
iv=mat('Porcelain ivory','FFF0D0',.05,.29)
red=mat('Poppy coral lacquer','E93427',.08,.26)
gold=mat('Satin brass','CF852A',.75,.28)
rim=mat('Champagne','F8C46F',.69,.27)
rub=mat('Charcoal rubber shared','292C34',0,.53)
gun=mat('Graphite alloy','424650',.53)
black=mat('Deep gasket','151924',.1)
glass=mat('Smoked visor','101B29',.27,.19)
mint=mat('Seafoam light','69FFDC',.08,.22,2.3)
shade=mat('Cove shadow','957E61',.34)
floor=mat('Studio','DFE3E5',0,.79)
def finish(o,n,m,r=0,parent=None):
    o.name=n
    o.data.name=n
    o.data.materials.append(m)
    if parent:o.parent=parent
    for p in o.data.polygons:p.use_smooth=True
    if r:
        mod=o.modifiers.new('Soft edges','BEVEL')
        mod.width=r
        mod.segments=6 if r>.05 else 3
        mod.harden_normals=True
        o.modifiers.new('Surface normals','WEIGHTED_NORMAL')
    return o
def box(n,pt,size,r,m,parent=None):
    b.ops.mesh.primitive_cube_add(size=1,location=pt)
    o=b.context.object
    o.dimensions=size
    b.ops.object.transform_apply(location=False,rotation=False,scale=True)
    return finish(o,n,m,r,parent)
def cyl(n,pt,r,d,m,be=.015,axis='z',parent=None):
    b.ops.mesh.primitive_cylinder_add(vertices=64,radius=r,depth=d,location=pt,rotation=(pi/2 if axis=='y' else 0,pi/2 if axis=='x' else 0,0))
    return finish(b.context.object,n,m,be,parent)
def ball(n,pt,r,m,parent=None):
    b.ops.mesh.primitive_uv_sphere_add(segments=48,ring_count=24,radius=r,location=pt)
    return finish(b.context.object,n,m,0,parent)
def ring(n,pt,r,t,m):
    b.ops.mesh.primitive_torus_add(major_radius=r,minor_radius=t,major_segments=64,minor_segments=12,location=pt,rotation=(0,pi/2,0))
    return finish(b.context.object,n,m)
# rounded rectangles with independent corner and lip radii
def plate(n,pt,w,h,d,r,lip,m,parent=None,angle=0):
    vs=[]
    for y in [d/2,-d/2]:
        for i,(x,z) in enumerate([(1,1),(-1,1),(-1,-1),(1,-1)]):
            for j in range(13):
                a=(i+j/12)*pi/2
                vs.append((x*(w/2-r)+r*cos(a),y,z*(h/2-r)+r*sin(a)))
    k=len(vs)//2
    fs=[tuple(reversed(range(k))),tuple(range(k,k*2))]
    for i in range(k):
        j=(i+1)%k
        fs.append((i,j,j+k,i+k))
    mesh=b.data.meshes.new(n)
    mesh.from_pydata(vs,[],fs)
    o=b.data.objects.new(n,mesh)
    S.collection.objects.link(o)
    o.location=pt
    o.rotation_euler.z=angle
    return finish(o,n,m,lip,parent)
box('Lower drivetrain',(0,0,.695),(2.15,3.16,.53),.205,gun)
box('Ivory hull',(0,0,1.065),(2.36,3.44,.80),.275,iv)
for side in [-1,1]:
    for i in range(3):
        y=.145+(i-1)*.21
        plate('Vent chamfer',(side*1.18,y,1.08),.126,.358,.014,.062,.005,shade,None,side*pi/2)
        plate('Vent recess',(side*1.187,y,1.08),.092,.316,.012,.045,.004,black,None,side*pi/2)
# bumper and inset running lights
plate('Bumper',(0,-1.713,.951),1.69,.225,.106,.11,.035,gun)
for x in [-.642,.642]:
    cyl('Lamp bezel',(x,-1.775,.951),.078,.045,gold,.012,'y')
    cyl('Lamp lens',(x,-1.80,.951),.054,.019,mint,.008,'y')
for y in [-1.13,1.13]:
    cyl('Axle',(0,y,.69),.183,3.11,gun,.035,'x')
    for s in [-1,1]:
        name=('Right' if s>0 else 'Left')+(' fore ' if y<0 else ' aft ')
        def wheel(label,x,r,d,m,be):
            return cyl(name+label,(s*(x+.115),y,.69),r,d,m,be,'x')
        wheel('tire',1.36,.637,.564,rub,.115)
        for i in range(24):
            a=i*pi/12
            o=box(name+'tread',(s*1.475,y-.642*sin(a),.69+.642*cos(a)),(.491,.123,.096),.032,rub)
            o.rotation_euler.x=a
        ring(name+'sidewall',(s*1.754,y,.69),.481,.012,rub)
        wheel('seat',1.631,.403,.073,black,.023)
        wheel('brass hub',1.664,.35,.086,gold,.038)
        ring(name+'rim',(s*1.819,y,.69),.291,.017,rim)
        wheel('boss',1.711,.162,.064,rim,.025)
        wheel('cap',1.748,.098,.034,gun,.014)
        for a in range(5):
            t=a*2*pi/5
            cyl(name+'bolt',(s*1.823,y+.224*sin(t),.69+.224*cos(t)),.024,.015,gun,.005,'x')
for name,z,r,d,m in [('Pivot base',1.464,.543,.114,gun),('Collar',1.549,.413,.11,gold),('Neck',1.67,.33,.219,black),('Bearing',1.762,.434,.093,gun)]:
    cyl(name,(0,-.31,z),r,d,m,.029)
b.ops.object.empty_add(location=(0,-.31,2.417))
head=b.context.object
head.name='Head swivel'
head.rotation_euler.z=.16
box('Coral shell',(0,0,0),(2.23,1.39,1.348),.323,red,head)
plate('Visor seal',(0,-.665,0),1.976,1.094,.125,.307,.046,black,head)
plate('Face glass',(0,-.724,0),1.867,.987,.094,.277,.04,glass,head)
for s in [-1,1]:
    o=plate('Mint eye',(s*.408,-.774,.018),.261,.476,.061,.129,.026,mint,head)
    o.rotation_euler.y=-s*.085
for s in [-1,1]:
    for x,r,d,m in [(1.11,.29,.068,red),(1.153,.199,.057,gold),(1.186,.119,.031,rim)]:
        cyl('Temple dial',(s*x,.047,0),r,d,m,.014,'x',head)
cyl('Antenna socket',(-.657,.135,.698),.144,.104,gun,.026,'z',head)
cyl('Antenna ferrule',(-.657,.135,.766),.093,.067,gold,.014,'z',head)
o=cyl('Aerial',(-.717,.135,1.046),.037,.59,gun,.009,'z',head)
o.rotation_euler.y=-.21
ball('Signal ball',(-.778,.135,1.33),.143,red,head)
b.ops.mesh.primitive_plane_add(size=2000,location=(0,0,-.001))
ground=finish(b.context.object,'Cyclorama',floor)
def point(o,p):
    o.rotation_euler=(Vector(p)-o.location).to_track_quat('-Z','Y').to_euler()
b.ops.object.camera_add(location=(6.57,-9.21,4.64))
cam=b.context.object
cam.data.lens=70
point(cam,(0,0,1.681))
S.camera=cam
def light(n,p,power,size,color):
    b.ops.object.light_add(type='AREA',location=p)
    o=b.context.object
    o.name=n
    o.data.energy=power
    o.data.shape='DISK'
    o.data.size=size
    o.data.color=color
    point(o,(0,0,1.2))
light('Silk',(-4,-5,7),880,4.3,(1,.893,.79))
light('Fill',(5,-2,5),510,4,(.78,.896,1))
light('Edge',(1,4,6.5),1050,3.2,(1,.94,.81))
S.world.use_nodes=True
S.world.node_tree.nodes['Background'].inputs[0].default_value=(.61,.69,.82,1)
S.render.engine='CYCLES'
S.cycles.device='CPU'
S.cycles.samples=80
S.cycles.use_denoising=True
S.cycles.max_bounces=5
S.render.resolution_x=S.render.resolution_y=512
S.render.resolution_percentage=100
S.view_settings.view_transform='AgX'
S.view_settings.look='AgX - Medium High Contrast'
S.render.image_settings.file_format='PNG'
S.render.filepath=os.path.abspath('first.png')
b.context.preferences.filepaths.save_version=0
b.ops.object.select_all(action='DESELECT')
for o in S.objects:
    if o!=ground and o.type in {'MESH','EMPTY'}:o.select_set(True)
b.ops.export_scene.gltf(filepath=os.path.abspath('first.glb'),export_format='GLB',use_selection=True,export_apply=True)
b.ops.wm.save_as_mainfile(filepath=os.path.abspath('first.blend'))
b.ops.render.render(write_still=True)
