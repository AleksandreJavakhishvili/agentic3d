import bpy as b, math
from mathutils import Vector as V
from math import pi,sin,cos
s=b.context.scene
b.ops.object.select_all(action='SELECT')
b.ops.object.delete()
p=b.context.preferences.addons['cycles'].preferences
p.compute_device_type='METAL'
p.get_devices()
for d in p.devices:
    d.use=d.type=='METAL'
assert any(d.use for d in p.devices)
s.render.engine='CYCLES'
s.cycles.device='GPU'
s.cycles.samples=64
s.cycles.use_denoising=True
s.render.resolution_x=s.render.resolution_y=1024
s.render.resolution_percentage=100
s.render.image_settings.file_format='PNG'
s.render.use_file_extension=True
s.render.filepath=b.path.abspath('//result.png')
s.view_settings.view_transform='AgX'
s.view_settings.look='AgX - Medium High Contrast'

def mat(h,r=.43,m=0):
    a=b.data.materials.new(h)
    a.use_nodes=True
    q=a.node_tree.nodes.get('Principled BSDF').inputs
    q['Base Color'].default_value=[(i/255)**2.2 for i in bytes.fromhex(h)]+[1]
    q['Roughness'].default_value=r
    q['Metallic'].default_value=m
    return a
rust=mat('D9511D')
fire=mat('F7742C')
red=mat('A73318')
milk=mat('FFE8B9')
white=mat('FFF8DE')
choc=mat('44232A')
paw=mat('301F27')
ink=mat('170F19',.19)
coffee=mat('57262A',.25)
sea=mat('087277')
deep=mat('073F50')
mint=mat('179795')
gold=mat('FFB844',.26,.65)
leather=mat('864026')
edge=mat('BF6735')
wax=mat('C52526',.3)
stone=mat('FFE6CB')
peach=mat('F5AC8D')
glint=mat('FFFFFF')
q=glint.node_tree.nodes.get('Principled BSDF').inputs
q['Emission Color'].default_value=(1,1,1,1)
q['Emission Strength'].default_value=1.5
O=(0,0,0)
P=None
def put(o,c,l=O,t=O):
    o.parent=P
    o.location=l
    o.rotation_euler=t
    if c:o.data.materials.append(c)
    return o
def group(l,t):
    o=b.data.objects.new('pivot',None)
    s.collection.objects.link(o)
    return put(o,None,l,t)
def smooth(o):
    for f in o.data.polygons:f.use_smooth=True
    return o
def ball(c,l,r,t=O):
    b.ops.mesh.primitive_uv_sphere_add(segments=56,ring_count=36)
    o=put(b.context.object,c,l,t)
    o.scale=r
    return smooth(o)
def bevel(o,r):
    a=o.modifiers.new('rolled','BEVEL')
    a.width=r
    a.segments=6
    o.modifiers.new('normals','WEIGHTED_NORMAL')
    return smooth(o)
def box(c,l,r,k,t=O):
    b.ops.mesh.primitive_cube_add(size=1)
    o=b.context.object
    o.dimensions=r
    b.ops.object.transform_apply(location=False,rotation=False,scale=True)
    return bevel(put(o,c,l,t),k)
def disk(c,l,r,h,k,t=O):
    b.ops.mesh.primitive_cylinder_add(vertices=96,radius=r,depth=h)
    return bevel(put(b.context.object,c,l,t),k)
def line(c,r,*pts):
    a=b.data.curves.new('welt','CURVE')
    a.dimensions='3D'
    a.resolution_u=20
    a.bevel_depth=r
    a.bevel_resolution=5
    a.use_fill_caps=True
    u=a.splines.new('BEZIER')
    u.bezier_points.add(len(pts)-1)
    for v,x in zip(u.bezier_points,pts):
        v.co=x
        v.handle_left_type=v.handle_right_type='AUTO'
    o=b.data.objects.new('welt',a)
    s.collection.objects.link(o)
    return put(o,c)
def mesh(v,f,c):
    a=b.data.meshes.new('form')
    a.from_pydata(v,[],f)
    o=b.data.objects.new('form',a)
    s.collection.objects.link(o)
    return put(o,c)
def tile(c,pts,y,h,k):
    n=len(pts)
    v=[(x,d,z) for d in (y-h/2,y+h/2) for x,z in pts]
    f=[list(range(n)),list(reversed(range(n,2*n)))]
    for i in range(n):
        j=(i+1)%n
        f.append((i,i+n,j+n,j))
    return bevel(mesh(v,f,c),k)
def sweep(colors,pts,depth=1):
    v=[];f=[];N=40
    for i,(*a,r) in enumerate(pts):
        tangent=V(pts[min(i+1,len(pts)-1)][:3])-V(pts[max(i-1,0)][:3])
        x=V((0,1,0)).cross(tangent).normalized()
        y=tangent.cross(x).normalized()
        for j in range(N):
            w=2*pi*j/N
            v.append(V(a)+r*(cos(w)*x+depth*sin(w)*y))
            if i:
                h=(i-1)*N+j
                k=(i-1)*N+(j+1)%N
                f.append((h,k,k+N,h+N))
    o=smooth(mesh(v,f,colors[0]))
    for c in colors[1:]:o.data.materials.append(c)
    for a in o.data.polygons:a.material_index=min(a.index//N,len(colors)-1)
    o.modifiers.new('soft','SUBSURF').render_levels=3

ball(peach,(0,0,-.053),(200,200,.05))
disk(stone,(0,0,.115),2.46,.23,.085)
disk(gold,(0,0,.064),2.455,.018,.007)
sweep([red,rust,fire,red,red,fire,fire,red,red,fire,fire,red,red,milk],[
(.05,.54,.85,.03),(.52,.64,.8,.24),(.98,.67,.77,.36),(1.38,.66,.85,.43),
(1.63,.62,.99,.48),(1.85,.59,1.18,.52),(2.01,.57,1.4,.55),(2.12,.55,1.66,.57),
(2.17,.53,1.94,.58),(2.17,.5,2.21,.57),(2.15,.47,2.46,.55),(2.12,.43,2.68,.51),
(2.08,.4,2.9,.46),(2.07,.38,3.1,.39),(2.1,.36,3.3,.31),(2.19,.33,3.51,.18),(2.35,.31,3.67,.002)])
for i in [-1,1]:
    x=-.22+i*.51
    ball(choc,(x,0,.85),(.348,.385,.59),(0,i*.22,0))
    ball(paw,(x+.085*i,-.13-.13*i,.465),(.395,.535,.262),(0,0,i*.31))
ball(choc,(-.23,0,1.58),(.874,.692,1.04))
ball(rust,(-.24,-.06,2.03),(.83,.68,.738))
ball(milk,(-.29,-.51,2.06),(.49,.265,.481))
# shoulder strap
path=[(.52,-.18,2.42),(.34,-.61,2.23),(.03,-.779,2.014),(-.38,-.766,1.74),(-.83,-.58,1.42),(-1.23,-.39,1.33)]
line(leather,.117,*path)
line(edge,.012,*[(x,y-.103,z+.043) for x,y,z in path])
box(gold,(.154,-.852,2.096),(.094,.062,.257),.023,(0,-.59,0))
ball(paw,(-1.02,-.155,1.84),(.317,.36,.563),(0,.41,0))
P=group((-1.058,-.696,1.225),(.03,-.165,-.22))
box(deep,O,(1.08,.477,.89),.164)
box(sea,(0,-.074,0),(1.03,.414,.866),.128)
box(leather,(0,.02,.423),(.86,.31,.093),.043)
box(deep,(0,-.243,.16),(1.064,.206,.526),.097)
box(mint,(0,-.266,.19),(1.06,.204,.5),.094)
for i in range(12):
    x=(i-5.5)*.075
    box(milk,(x,-.363,.048),(.041,.013,.011),.005)
box(leather,(0,-.381,-.044),(.225,.077,.351),.038)
front=(pi/2,0,0)
disk(gold,(0,-.439,-.061),.081,.052,.016,front)
for i in [-1,1]:disk(gold,(i*.425,-.37,.318),.028,.023,.009,front)
P=None
ball(choc,(.594,-.189,1.85),(.34,.39,.568),(0,-.366,0))
P=group((.31,-.941,1.551),(-.14,-.211,.018))
box(milk,O,(1.159,.107,.782),.05)
tile(white,[(-.556,.36),(-.034,-.077),(.034,-.077),(.556,.36)],-.065,.046,.02)
for i in [-1,1]:line(stone,.012,(i*.54,-.057,-.342),(i*.148,-.057,.016))
disk(wax,(0,-.107,-.036),.137,.068,.025,front)
disk(red,(0,-.145,-.036),.098,.016,.007,front)
for i in [-1,1]:ball(wax,(i*.024,-.16,-.037),(.033,.014,.06),(0,i*.55,0))
P=None
ball(paw,(.806,-.738,1.57),(.292,.44,.29),(.09,.25,-.23))
for j in range(3):
    ball(paw,(.72+.033*j,-1.104,1.728-.134*j),(.168,.131,.105),(0,-.183,0))
# head
P=group((-.312,-.062,3.316),(-.056,-.095,-.145))
ball(rust,O,(1.543,1.069,1.204))
for i in [-1,1]:
    H=P
    P=group((i*1.07,0,.763),(0,i*.497,i*.16))
    for c,y,h,r in [(rust,0,.445,1),(milk,-.142,.309,.91),(choc,-.254,.178,.647)]:
        tile(c,[(x*r,z*r) for x,z in [(-.504,-.35),(.504,-.35),(.399,.137),(.18,.613),(-.18,.613),(-.399,.137)]],y,h,h*.46)
    P=H
    for z,w in [(-.366,1.763),(-.623,1.575)]:
        sweep([milk],[(i*.42,-.608,z,.035),(i*.795,-.65,z,.337),(i*1.14,-.542,z,.355),(i*(w-.235),-.421,z+.047,.192),(i*w,-.316,z+.244,.002)],.9)
    ball(milk,(i*.829,-.727,-.41),(.616,.264,.319),(0,-i*.23,i*.411))
    ball(red,(i*.621,-.868,.008),(.421,.143,.484),(0,0,i*.305))
    ball(milk,(i*.684,-.823,.484),(.233,.092,.123),(0,i*.266,i*.364))
    x=i*.628
    ball(coffee,(x,-.965,.009),(.309,.19,.352),(0,0,i*.24))
    ball(ink,(x-.014,-1.011,.043),(.279,.172,.308),(0,0,i*.198))
    ball(glint,(x-.099,-1.169,.169),(.061,.026,.061))
    ball(glint,(x+.063,-1.185,.104),(.023,.014,.023))
ball(milk,(0,-.978,-.366),(.647,.292,.373))
ball(paw,(0,-1.257,-.21),(.197,.106,.111))
line(ink,.024,(-.254,-1.223,-.411),(-.102,-1.257,-.486),(.099,-1.254,-.477),(.277,-1.221,-.371))
ball(ink,(.275,-1.221,-.37),(.036,.028,.032))
P=group((.033,-.12,1.023),(.014,.173,0))
ball(deep,(0,0,.026),(1.021,.858,.262))
ball(sea,(0,.015,.243),(1.142,.909,.414))
ball(mint,(0,0,.645),(.119,.105,.06))
ball(deep,(0,-.732,.01),(1.053,.748,.103),(.086,0,0))
ball(sea,(0,-.751,.048),(1.023,.724,.084),(.086,0,0))
line(gold,.027,(-.945,-.45,.151),(-.62,-.742,.138),(0,-.892,.132),(.62,-.742,.138),(.945,-.45,.151))
for i in [-1,1]:disk(gold,(i*.932,-.471,.154),.056,.052,.013,front)
disk(deep,(0,-.891,.312),.254,.088,.028,front)
disk(gold,(0,-.945,.312),.216,.063,.021,front)
box(deep,(0,-.986,.312),(.284,.029,.186),.014)
line(gold,.016,(-.133,-1,.388),(0,-1.003,.302),(.133,-1,.388))
P=None
def aim(o,l,target):
    o.location=l
    o.rotation_euler=(V(target)-V(l)).to_track_quat('-Z','Y').to_euler()
b.ops.object.camera_add()
s.camera=b.context.object
aim(s.camera,(.057,-18,5.42),(.057,0,2.394))
s.camera.data.type='ORTHO'
s.camera.data.ortho_scale=6.67
s.world.node_tree.nodes['Background'].inputs[0].default_value=(.52,.378,.34,1)
def light(l,w,r,c,target=(0,0,2)):
    b.ops.object.light_add(type='AREA')
    o=b.context.object
    o.data.energy=w
    o.data.shape='DISK'
    o.data.size=r
    o.data.color=c
    aim(o,l,target)
light((-4,-5,8),835,4.6,(1,.852,.726))
light((4,-4,4),385,4,(.753,.895,1))
light((3,2.6,7),1060,3,(1,.614,.32))
light((-2,6,9),1050,8,(1,.78,.66),(0,10,0))
b.ops.render.render(write_still=True)
