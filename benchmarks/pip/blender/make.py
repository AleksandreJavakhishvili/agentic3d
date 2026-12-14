import bpy as b, math as m, os
from mathutils import Vector, Euler
from math import sin,cos,pi
out=os.path.dirname(os.path.abspath(__file__))
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene
s.render.engine='CYCLES'
s.cycles.device='CPU'
s.cycles.samples=64
s.cycles.use_denoising=True
s.render.resolution_x=s.render.resolution_y=1024
s.render.resolution_percentage=100
s.render.image_settings.file_format='PNG'
s.view_settings.view_transform='AgX'
s.view_settings.look='AgX - Medium High Contrast'
def mat(name,h,r=.43,metal=0):
    a=b.data.materials.new(name);a.use_nodes=True
    p=a.node_tree.nodes.get('Principled BSDF').inputs
    p['Base Color'].default_value=tuple(((v/255+.055)/1.055)**2.4 for v in bytes.fromhex(h))+(1,)
    p['Roughness'].default_value=r;p['Metallic'].default_value=metal
    return a
red=mat('Paprika','D95221')
orange=mat('Apricot','F77B30')
stripe=mat('Cinnamon','A3361B')
cream=mat('Vanilla','FFF0CA')
dark=mat('Espresso','42232A')
black=mat('Licorice','200F19',.32)
eye=mat('Polished obsidian','180E14',.13)
white=mat('Catchlight','FFFFFF',.2)
teal=mat('Lagoon','007F82')
edge=mat('Deep ocean','074553')
mint=mat('Turquoise piping','48BFB3')
gold=mat('Brushed brass','FFBB48',.27,.68)
leather=mat('Chestnut','8F4224')
paper=mat('Vellum','FFE6AB')
wax=mat('Vermilion','CC2023',.3)
pink=mat('Inner ear','F68A68')
stone=mat('Travertine','FFE5CC')
peach=mat('Cyclorama','EFAB8B',.8)
def setup(o,n,p,a,g=None,r=(0,0,0)):
    o.name=n;o.parent=g;o.location=p;o.rotation_euler=r
    if a:o.data.materials.append(a)
    return o
def group(p,r,g=None):
    o=b.data.objects.new('Assembly',None);s.collection.objects.link(o)
    return setup(o,'Assembly',p,None,g,r)
def smooth(o):
    for f in o.data.polygons:f.use_smooth=True
    return o
def ball(n,p,d,a,g=None,r=(0,0,0),t=0):
    b.ops.mesh.primitive_uv_sphere_add(segments=64,ring_count=40)
    o=b.context.object
    for v in o.data.vertices:
        x,y,z=v.co;v.co=(x*d[0]*(1-t*z),y*d[1]*(1-t*z),z*d[2])
    return setup(smooth(o),n,p,a,g,r)
def block(n,p,d,a,k,g=None,cyl=False):
    if cyl:b.ops.mesh.primitive_cylinder_add(vertices=128,radius=d[0],depth=d[2])
    else:b.ops.mesh.primitive_cube_add(size=1)
    o=b.context.object
    if not cyl:
        for v in o.data.vertices:v.co=tuple(x*y for x,y in zip(v.co,d))
    q=o.modifiers.new('Soft edges','BEVEL');q.width=k;q.segments=6
    o.modifiers.new('Weighted normals','WEIGHTED_NORMAL')
    return setup(smooth(o),n,p,a,g)
def line(points,w,a,g=None):
    c=b.data.curves.new('Trim','CURVE');c.dimensions='3D';c.resolution_u=20
    c.bevel_depth=w;c.bevel_resolution=5;c.use_fill_caps=True
    sp=c.splines.new('BEZIER');sp.bezier_points.add(len(points)-1)
    for v,p in zip(sp.bezier_points,points):
        v.co=p;v.handle_left_type=v.handle_right_type='AUTO'
    o=b.data.objects.new('Trim',c);s.collection.objects.link(o);o.parent=g;c.materials.append(a)
    return o
block('Plinth',(0,0,.04),(2.27,0,.28),stone,.095,None,True)
block('Foot',(0,0,-.105),(2.12,0,.06),stone,.02,None,True)
b.ops.mesh.primitive_plane_add(size=200,location=(0,0,-.135))
b.context.object.data.materials.append(peach)
# Swept plume with continuous rings
path=[Vector(p) for p in [(-.4,.76,.81,.25),(.35,.76,.72,.36),(1.37,.76,.83,.47),(1.99,.76,1.29,.54),(2.23,.76,2.02,.57),(2.21,.76,2.83,.49),(2.32,.76,3.36,.31),(2.55,.76,3.69,.003),(2.83,.76,3.92,0)]]
def sample(i,t):
    a,b,c,d=path[i:i+4]
    return b+.5*t*(c-a+t*(2*a-5*b+4*c-d+t*(3*(b-c)+d-a)))
vs=[];fs=[]
for j in range(145):
    i=min(j//24,5);t=j/24-i
    x,y,z,w=sample(i,t)
    dx,_,dz,_=sample(i,t+.001)-sample(i,t-.001)
    u=m.atan2(dz,dx)
    for k in range(64):
        f=k*pi/32
        vs.append((x-w*sin(u)*cos(f),y+w*sin(f),z+w*cos(u)*cos(f)))
        if j:
            h=j*64+k;l=j*64+(k+1)%64
            fs.append((h-64,h,l,l-64))
mesh=b.data.meshes.new('Plume');mesh.from_pydata(vs,[],fs)
o=b.data.objects.new('Ringtail',mesh);s.collection.objects.link(o);smooth(o)
for a in [stripe,orange,red,cream]:mesh.materials.append(a)
for f in mesh.polygons:
    j=f.index//64
    f.material_index=[2,0,1,0,1,0,1,2,3][sum(j>=v for v in (17,30,44,57,70,83,97,115))]
for i in [-1,1]:
    ball('Boot',(i*.46,0,.76),(.34,.37,.57),dark,r=(0,-i*.18,0))
    ball('Paw',(i*.53,-.21+i*.12,.43),(.39,.53,.268),dark,r=(0,0,i*.25))
ball('Coat',(0,0,1.75),(.84,.69,1.06),red,t=.18)
ball('Bib',(-.09,-.47,1.94),(.59,.3,.77),cream)
line([(-.67,0,2.44),(-.57,-.49,2.35),(-.17,-.78,2.08),(.42,-.68,1.68),(.95,-.46,1.47)],.104,leather)
bag=group((1,-.48,1.27),(0,-.15,.36))
block('Mailbag',(0,0,0),(.94,.48,.84),edge,.14,bag)
block('Pocket',(0,-.085,0),(.89,.4,.77),teal,.11,bag)
block('Flap',(0,-.25,.17),(.94,.16,.47),teal,.078,bag)
block('Tab',(0,-.335,-.07),(.18,.08,.33),leather,.038,bag)
ball('Clasp',(0,-.39,-.05),(.087,.035,.087),gold,bag)
for i in [-1,1]:
    ball('Sleeve',(i*.72,-.33,2.03),(.32,.38,.52),dark,r=(-.45,-i*.25,0))
letter=group((-.23,-1.02,1.88),(-.15,-.17,.05))
block('Letter',(0,0,0),(1.35,.095,.86),paper,.046,letter)
line([(-.64,-.052,.37),(0,-.054,-.065),(.64,-.052,.37)],.013,leather,letter)
ball('Wax',(0,-.075,-.055),(.151,.052,.15),wax,letter)
ball('Stamp',(0,-.121,-.055),(.094,.017,.094),wax,letter)
for i in [-1,1]:
    ball('Mitten',(i*.68,-.035,-.075+i*.055),(.29,.277,.31),dark,letter)
    ball('Thumb',(i*.51,-.156,.035),(.14,.105,.17),dark,letter)
# Head
H=group((-.24,-.08,3.56),(.045,-.1,-.09))
for i in [-1,1]:
    E=group((i*1.15,0,.88),(0,i*.52,0),H)
    ball('Ear',(0,0,0),(.46,.29,.65),cream,E,t=.47)
    ball('Ear lining',(0,-.123,.018),(.361,.22,.53),dark,E,t=.46)
    ball('Velvet',(0,-.228,-.04),(.25,.135,.35),pink,E,t=.43)
ball('Head',(0,0,0),(1.52,1.1,1.27),red,H,t=.12)
for i in [-1,1]:
    for x,z,w in [(1.32,-.23,.415),(1.22,-.52,.37)]:
        ball('Whiskers',(i*x,-.395,z),(.225,.31,w),cream,H,(0,i*1.23,0),.55)
    ball('Cheek',(i*.93,-.708,-.43),(.61,.278,.36),cream,H,(0,-i*.32,i*.44))
    ball('Mask',(i*.627,-.923,-.12),(.402,.136,.524),stripe,H,(0,-i*.28,i*.32))
    ball('Eye',(i*.62,-1.019,.009),(.265,.17,.316),eye,H,(0,0,i*.3))
    ball('Spark',(i*.62-.052,-1.184,.121),(.059,.034,.059),white,H)
    ball('Brow',(i*.69,-.893,.507+i*.038),(.248,.117,.127),cream,H,(0,i*.23,i*.35))
ball('Muzzle',(0,-1.028,-.379),(.631,.245,.371),cream,H)
ball('Nose',(0,-1.27,-.238),(.194,.116,.126),black,H,t=-.32)
line([(-.226,-1.254,-.424),(-.12,-1.27,-.49),(.051,-1.27,-.49),(.216,-1.251,-.416),(.286,-1.24,-.342)],.025,black,H)
C=group((-.09,-.18,1.12),(.12,-.085,0),H)
ball('Crown',(0,0,.13),(1.066,.915,.453),teal,C,t=-.21)
block('Hatband',(0,0,-.023),(.954,0,.232),edge,.06,C,True)
block('Cord',(0,0,.056),(.961,0,.046),mint,.02,C,True)
ball('Visor',(0,-.744,-.109),(.947,.59,.084),edge,C)
ball('Button',(0,0,.579),(.112,.11,.056),gold,C)
ball('Badge',(0,-.956,.127),(.233,.068,.23),gold,C)
block('Insignia',(0,-1.022,.13),(.294,.038,.19),edge,.018,C)
line([(-.131,-1.045,.2),(0,-1.046,.113),(.131,-1.045,.2)],.016,gold,C)
def aim(o,p):
    o.rotation_euler=(Vector(p)-o.location).to_track_quat('-Z','Y').to_euler()
b.ops.object.camera_add(location=(3.6,-19,6.45))
s.camera=b.context.object
aim(s.camera,(.21,0,2.57))
s.camera.data.type='ORTHO';s.camera.data.ortho_scale=6.95
s.world=b.data.worlds.new('Studio');s.world.color=(.43,.32,.29)
def light(p,w,d,c):
    b.ops.object.light_add(type='AREA',location=p)
    o=b.context.object;o.data.energy=w;o.data.shape='DISK';o.data.size=d;o.data.color=c
    aim(o,(0,0,2))
light((-4,-5,8),1030,5,(1,.84,.7))
light((5,-5,5),650,4,(.77,.91,1))
light((2,3,7),1150,3,(1,.65,.37))
s.render.filepath=os.path.join(out,'result.png')
b.ops.wm.save_as_mainfile(filepath=os.path.join(out,'source.blend'))
b.ops.render.render(write_still=True)
