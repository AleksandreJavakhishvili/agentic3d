import bpy, math, os
from mathutils import Vector
from math import sin,cos,pi
b=bpy
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene
out=os.path.dirname(os.path.abspath(__file__))
def mat(name,h,r=.46,m=0):
    a=b.data.materials.new(name)
    a.use_nodes=True
    p=a.node_tree.nodes['Principled BSDF']
    c=[(int(h[i:i+2],16)/255)**2.2 for i in (0,2,4)]
    p.inputs['Base Color'].default_value=(*c,1)
    p.inputs['Roughness'].default_value=r
    p.inputs['Metallic'].default_value=m
    return a
red=mat('Persimmon','D75120')
orange=mat('Apricot','F47A32')
rus=mat('Cinnamon','A23519')
milk=mat('Vanilla','FFF0CD')
tan=mat('Honey','FFB456')
dark=mat('Espresso','382028')
mask=mat('Chestnut','782C1F')
eye=mat('Obsidian','1B1018',.14)
nose=mat('Nose','2D151A',.28)
white=mat('Glints','FFFFFF',.2)
teal=mat('Lagoon','08787A')
light=mat('Turquoise','16A0A0')
deep=mat('Petrol','073F4D')
gold=mat('Brushed brass','FFB743',.26,.65)
strap=mat('Saddle','924221')
paper=mat('Parchment','FFE0A1')
wax=mat('Wax','BE162A',.29)
stone=mat('Travertine','FFE3C6')
peach=mat('Blush','F6AD8F',.8)
def finish(o,n,p,a,rot=(0,0,0),parent=None):
    o.name=n
    o.parent=parent
    o.location=p
    o.rotation_euler=rot
    if a:
        o.data.materials.append(a)
        for f in o.data.polygons:f.use_smooth=True
    return o
def group(n,p,r):
    o=b.data.objects.new(n,None)
    s.collection.objects.link(o)
    return finish(o,n,p,None,r)
def ball(n,p,d,a,r=(0,0,0),g=None):
    b.ops.mesh.primitive_uv_sphere_add(segments=64,ring_count=40)
    o=finish(b.context.object,n,p,a,r,g)
    o.scale=d
    return o
def bevel(o,w):
    t=o.modifiers.new('Soft edges','BEVEL')
    t.width=w
    t.segments=6
    o.modifiers.new('Normals','WEIGHTED_NORMAL')
    return o
def box(n,p,d,a,w,g=None):
    b.ops.mesh.primitive_cube_add(size=1)
    o=b.context.object
    o.dimensions=d
    b.ops.object.transform_apply(location=False,rotation=False,scale=True)
    return bevel(finish(o,n,p,a,parent=g),w)
def line(n,pts,w,a,g=None):
    c=b.data.curves.new(n,'CURVE')
    c.dimensions='3D'
    c.resolution_u=20
    c.bevel_depth=w
    c.bevel_resolution=5
    c.use_fill_caps=True
    t=c.splines.new('BEZIER')
    t.bezier_points.add(len(pts)-1)
    for u,p in zip(t.bezier_points,pts):
        u.co=p
        u.handle_left_type=u.handle_right_type='AUTO'
    o=b.data.objects.new(n,c)
    s.collection.objects.link(o)
    c.materials.append(a)
    o.parent=g
    return o
# loft elliptical sections in the XZ plane
def loft(n,rows,colors,g=None):
    v=[];f=[];N=32
    for i,(x,y,z,w,h,angle,*_) in enumerate(rows):
        for j in range(N):
            t=2*pi*j/N
            v.append((x+w*cos(t)*cos(angle),y+h*sin(t),z+w*cos(t)*sin(angle)))
            k=i*N+j;l=i*N+(j+1)%N
            if i:f.append((k-N,l-N,l,k))
    mesh=b.data.meshes.new(n)
    mesh.from_pydata(v,[],f)
    o=b.data.objects.new(n,mesh)
    s.collection.objects.link(o)
    o.parent=g
    for a in colors:mesh.materials.append(a)
    for i,p in enumerate(mesh.polygons):
        p.use_smooth=True
        if len(colors)>1:p.material_index=rows[i//N][-1]
    o.modifiers.new('Sculpt','SUBSURF').levels=2
    o.modifiers[-1].render_levels=2
    return o
loft('Ringtail',[
(0,.42,.82,0,0,-1.45,0),(.55,.69,.81,.29,.3,-1.5,0),
(1,.78,.85,.4,.39,-1.34,1),(1.47,.8,1.04,.48,.46,-.98,0),
(1.83,.8,1.4,.55,.51,-.58,1),(2.02,.79,1.87,.58,.53,-.22,0),
(2.07,.77,2.36,.56,.5,.03,1),(2,.75,2.81,.49,.45,.23,2),
(1.88,.71,3.15,.41,.38,.38,2),(1.67,.68,3.51,.25,.22,.58,2),
(1.42,.66,3.72,0,0,.75,2)],[rus,orange,milk])
for z,r,d,a in [(.135,2.24,.27,stone),(.055,2.21,.04,gold)]:
    b.ops.mesh.primitive_cylinder_add(vertices=128,radius=r,depth=d)
    bevel(finish(b.context.object,'Dais',(0,0,z),a),d*.29)
for i in [-1,1]:
    ball('Hock',(i*.41,0,.84),(.32,.36,.57),dark,(0,-i*.2,0))
    ball('Boot',(i*.5,-.21+i*.13,.48),(.38,.49,.225),dark,(0,0,i*.26))
ball('Coat',(0,0,1.66),(.84,.645,.99),red)
ball('Bib',(0,-.51,1.92),(.58,.22,.72),milk)
line('Sling',[(-.72,0,2.25),(-.65,-.48,2.25),(0,-.764,1.88),(.8,-.49,1.42)],.105,strap)
bag=group('Mailbag',(.98,-.48,1.17),(0,-.14,.43))
box('Gusset',(0,0,0),(.87,.43,.81),deep,.14,bag)
box('Pocket',(0,-.12,0),(.84,.31,.76),teal,.12,bag)
box('Flap',(0,-.23,.155),(.9,.19,.49),light,.092,bag)
box('Tab',(0,-.334,-.04),(.165,.06,.29),strap,.03,bag)
ball('Snap',(0,-.379,-.05),(.065,.03,.065),gold,g=bag)
for i in [-1,1]:
    ball('Sleeve',(.78*i,-.32,1.93),(.295,.39,.53),dark,(-.68,-i*.17,0))
letter=group('Special delivery',(-.12,-.92,1.84),(-.12,-.14,.07))
box('Envelope',(0,0,0),(1.22,.11,.78),paper,.045,letter)
line('Fold',[(-.585,-.061,.35),(0,-.066,-.04),(.585,-.061,.35)],.016,strap,letter)
for i in [-1,1]:
    line('Seam',[(.58*i,-.057,-.35),(.21*i,-.06,.05)],.01,tan,letter)
ball('Seal',(0,-.084,-.045),(.134,.048,.13),wax,g=letter)
ball('Stamp',(0,-.121,-.045),(.084,.021,.084),gold,g=letter)
for i in [-1,1]:
    ball('Mitten',(.62*i,-.87,-.04*i+1.67),(.265,.225,.27),dark,(0,i*.4,0))
    ball('Thumb',(.48*i,-1.038,1.73-i*.04),(.12,.104,.14),dark)
H=group('Pip',(-.17,0,3.46),(.015,-.085,.078))
ball('Head',(0,0,0),(1.49,1.06,1.2),red,g=H)
for i in [-1,1]:
    for y,k,a in [(0,1,milk),(-.145,.79,dark),(-.22,.5,rus)]:
        loft('Ear',[(i*(1.04+u*k),y,.93+z*k,w*k,h*k,0) for u,z,w,h in
        [(-.17,-.56,0,0),(-.09,-.38,.49,.24),(0,0,.46,.265),(.18,.54,.235,.16),(.25,.64,0,0)]],[a],H)
    ball('Eye patch',(i*.626,-.876,-.075),(.405,.155,.457),mask,(0,-i*.34,i*.33),H)
    for off in [0,-.24]:
        loft('Whisker flare',[(i*(x+off*.75),y,z+off,w,h,-i*pi/2) for x,y,z,w,h in [
        (.32,-.91,-.43,0,0),(.69,-.84,-.454,.29,.22),(1.06,-.681,-.373,.34,.253),
        (1.4,-.45,-.26,.215,.2),(1.69,-.32,-.08,0,0)]],[milk],H)
    ball('Eye',(i*.59,-1.003,.026),(.245,.154,.29),eye,(0,0,i*.25),H)
    ball('Spark',(i*.59-.063,-1.144,.119),(.061,.029,.064),white,g=H)
    ball('Brow',(i*.6,-.854,.516+i*.041),(.213,.091,.113),milk,(0,i*.23,i*.32),H)
ball('Muzzle',(0,-1.01,-.303),(.563,.225,.356),milk,g=H)
ball('Button nose',(0,-1.233,-.174),(.157,.088,.101),nose,g=H)
line('Smile',[(-.19,-1.21,-.374),(-.092,-1.226,-.43),(.07,-1.225,-.438),(.234,-1.212,-.353)],.024,dark,H)
cap=group('Postal service',(-.19,-.085,1.021),(.105,.135,-.06))
cap.parent=H
ball('Band',(0,0,0),(1.012,.903,.247),deep,g=cap)
ball('Peak',(0,-.612,-.065),(.927,.666,.084),teal,(.07,0,0),cap)
ball('Crown',(0,0,.213),(1.099,.957,.405),teal,g=cap)
ball('Button',(0,0,.611),(.135,.134,.06),gold,g=cap)
ball('Medallion',(0,-.959,.216),(.219,.062,.219),gold,g=cap)
box('Insignia',(0,-1.02,.216),(.254,.026,.16),deep,.012,cap)
line('Wings',[(-.12,-1.04,.28),(0,-1.04,.21),(.12,-1.04,.28)],.012,gold,cap)
b.ops.mesh.primitive_plane_add(size=500)
b.context.object.data.materials.append(peach)
p=peach.node_tree.nodes['Principled BSDF']
p.inputs['Emission Color'].default_value=(1,.43,.28,1)
p.inputs['Emission Strength'].default_value=.31
s.world=b.data.worlds.new('Ambient')
s.world.color=(.32,.24,.22)
def aim(o,t):
    o.rotation_euler=(Vector(t)-o.location).to_track_quat('-Z','Y').to_euler()
for pos,size,power,color in [
    ((-4,-5,8),4.5,880,(1,.83,.69)),
    ((4,-4,5),4,440,(.77,.9,1)),
    ((2,3,7),3,1050,(1,.64,.36))]:
    b.ops.object.light_add(type='AREA',location=pos)
    o=b.context.object
    aim(o,(0,0,2.6))
    o.data.shape='DISK'
    o.data.size=size
    o.data.energy=power
    o.data.color=color
b.ops.object.camera_add(location=(5,-20,6.55))
s.camera=b.context.object
aim(s.camera,(.21,0,2.42))
s.camera.data.type='ORTHO'
s.camera.data.ortho_scale=6.96
s.render.engine='CYCLES'
s.cycles.device='CPU'
s.cycles.samples=64
s.cycles.use_adaptive_sampling=False
s.cycles.use_denoising=True
s.cycles.denoiser='OPENIMAGEDENOISE'
s.render.resolution_x=s.render.resolution_y=1024
s.render.resolution_percentage=100
s.render.image_settings.file_format='PNG'
s.view_settings.view_transform='AgX'
s.view_settings.look='AgX - Medium High Contrast'
s.render.filepath=os.path.join(out,'result.png')
b.ops.wm.save_as_mainfile(filepath=os.path.join(out,'pip.blend'))
b.ops.render.render(write_still=True)
