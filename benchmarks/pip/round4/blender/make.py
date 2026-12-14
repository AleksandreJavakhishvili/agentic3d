import bpy as b, math as m
from mathutils import Vector as V
from math import sin,cos,pi
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene
def mat(name,h,r=.46,metal=0):
    a=b.data.materials.new(name);a.use_nodes=True
    p=a.node_tree.nodes['Principled BSDF'].inputs
    p['Base Color'].default_value=tuple((i/255)**2.2 for i in bytes.fromhex(h))+(1,)
    p['Roughness'].default_value=r;p['Metallic'].default_value=metal
    return a
fox=mat('Persimmon','DC5822')
amber=mat('Marmalade','F37B32')
red=mat('Russet','A23419')
milk=mat('Vanilla','FFE5BD')
ear=mat('Ear','682E27')
paw=mat('Espresso','40232A')
black=mat('Glass','180E16',.16)
nose=mat('Cocoa','2A151A',.29)
shine=mat('Catchlight','FFFFFF',.19)
sea=mat('Peacock','087579',.38)
trim=mat('Lagoon','23A09A')
deep=mat('Petrol','093E49')
gold=mat('Brass','FFB849',.29,.65)
belt=mat('Saddle','944526',.39)
edge=mat('Honey','E59149')
paper=mat('Ivory','FFF2CD')
fold=mat('Crease','C58B57')
wax=mat('Wax','CA192E',.3)
def put(o,n,p,a,g=None,t=(0,0,0)):
    o.name=n;o.parent=g;o.location=p;o.rotation_euler=t
    if a:o.data.materials.append(a)
    return o
O=(0,0,0)
def group(p,t,g=None):
    o=b.data.objects.new('pivot',None);s.collection.objects.link(o)
    return put(o,'pivot',p,None,g,t)
def smooth(o):
    for f in o.data.polygons:f.use_smooth=True
    return o
def ball(p,d,a,g=None,t=O):
    b.ops.mesh.primitive_uv_sphere_add(segments=64,ring_count=40)
    o=put(b.context.object,a.name,p,a,g,t);o.scale=d
    return smooth(o)
def block(p,d,a,w,g=None,t=O,cyl=False):
    if cyl:b.ops.mesh.primitive_cylinder_add(vertices=96,radius=1,depth=2)
    else:b.ops.mesh.primitive_cube_add()
    o=b.context.object;o.scale=d
    b.ops.object.transform_apply(location=False,rotation=False,scale=True)
    put(o,a.name,p,a,g,t)
    v=o.modifiers.new('Rolled edges','BEVEL');v.width=w;v.segments=6
    o.modifiers.new('Normals','WEIGHTED_NORMAL')
    return smooth(o)
def line(P,w,a,g=None):
    c=b.data.curves.new('Piping','CURVE');c.dimensions='3D';c.resolution_u=16;c.bevel_depth=w;c.bevel_resolution=5;c.use_fill_caps=True
    q=c.splines.new('BEZIER');q.bezier_points.add(len(P)-1)
    for k,p in zip(q.bezier_points,P):
        k.co=p;k.handle_left_type=k.handle_right_type='AUTO'
    o=b.data.objects.new('Cord',c);s.collection.objects.link(o);put(o,a.name,O,a,g)
# Catmull-Rom swept forms
def sweep(P,a,g=None,flat=1,bands=None):
    P=list(map(V,P));N=48;L=12
    def sample(t):
        i=min(len(P)-2,max(0,int(t)));u=t-i
        A,B,C,D=P[max(0,i-1)],P[i],P[i+1],P[min(i+2,len(P)-1)]
        return B+.5*u*(C-A+u*(2*A-5*B+4*C-D+u*(3*(B-C)+D-A)))
    verts=[];faces=[];J=L*(len(P)-1)
    for j in range(J+1):
        t=j/L;c=sample(t);z=(sample(t+.001)-sample(t-.001)).xyz.normalized()
        x=V((0,1,0)).cross(z).normalized();y=z.cross(x)
        for i in range(N):
            h=2*pi*i/N
            verts.append(c.xyz+max(.0001,c.w)*(cos(h)*x+flat*sin(h)*y))
            if j:
                k=j*N+i;l=j*N+(i+1)%N
                faces.append((k-N,l-N,l,k))
    mesh=b.data.meshes.new('Sculpt');mesh.from_pydata(verts,[],faces);mesh.update()
    o=b.data.objects.new('Sculpt',mesh);s.collection.objects.link(o);smooth(put(o,a.name,O,a,g))
    if bands:
        mesh.materials.append(bands[0])
        for f in mesh.polygons:f.material_index=sum(f.index//N>=v for v in bands[1])%2
# pedestal and plume
stone=mat('Limestone','FBE5C9')
block((.22,0,.12),(2.45,2.45,.12),stone,.075,cyl=True)
sweep([(0,.54,1.02,.03),(.77,.71,.88,.38),(1.53,.77,.94,.52),(2.12,.78,1.37,.62),(2.34,.74,2.03,.64),(2.28,.66,2.68,.55),(2.02,.57,3.19,.35),(1.77,.5,3.46,.14),(1.63,.49,3.56,0)],fox,bands=(amber,[18,28,38,48,58,68,78]))
# boots
for i in (-1,1):
    y=-.13*i
    ball((.48*i,y,.91),(.365,.385,.57),paw,t=(0,.19*i,0))
    ball((.57*i,y-.18,.51),(.417,.55,.285),paw,t=(0,0,.29*i))
ball((0,0,1.74),(.875,.715,1.064),fox)
ball((0,-.33,1.53),(.765,.44,.725),paw)
ball((-.06,-.49,2.14),(.59,.32,.55),milk)
line([(.6,.17,2.42),(.69,-.37,2.38),(.42,-.76,2.12),(-.18,-.811,1.75),(-.95,-.51,1.37)],.118,belt)
# satchel
bag=group((-1,-.64,1.35),(.04,-.17,-.23))
block(O,(.55,.255,.465),deep,.135,bag)
block((0,-.056,0),(.53,.247,.45),sea,.11,bag)
block((0,-.286,.168),(.546,.092,.287),trim,.09,bag)
block((0,-.309,.19),(.545,.091,.28),sea,.09,bag)
block((0,-.413,-.068),(.104,.039,.202),belt,.034,bag)
ball((0,-.46,-.11),(.073,.035,.073),gold,bag)
for i in [-1,1]:
    ball((i*.427,-.399,.27),(.031,.017,.031),gold,bag)
# arms
for i in [-1,1]:
    sweep([(.48*i,0,2.29,.05),(.76*i,-.23,2.17,.29),(.929*i,-.61,1.95,.267),(.83*i,-.94,1.756,.255),(.59*i,-1.19,1.71,.19),(.5*i,-1.23,1.7,0)],paw)
letter=group((.065,-1.195,1.788),(-.12,-.145,.13))
block(O,(.679,.056,.413),paper,.039,letter)
for i in (-1,1):
    line([(i*.642,-.056,-.372),(i*.27,-.058,-.04)],.008,fold,letter)
    ball((i*.624,-.111,-.109),(.222,.193,.251),paw,letter,(0,i*.44,0))
    ball((i*.507,-.199,.011),(.116,.125,.138),paw,letter)
line([(-.651,-.057,.36),(-.109,-.06,-.044),(0,-.06,-.084),(.109,-.06,-.044),(.651,-.057,.36)],.012,fold,letter)
ball((0,-.091,-.065),(.147,.049,.143),wax,letter)
for i in [-1,1]:ball((i*.033,-.14,-.06),(.041,.013,.067),gold,letter,(0,i*.59,0))
# face
head=group((-.205,-.085,3.55),(-.045,-.099,.242))
for i in [-1,1]:
    e=group((1.01*i,0,.74),(0,.435*i,0),head)
    for y,w,h,a in [(0,.49,.79,milk),(-.099,.399,.69,red),(-.157,.326,.589,ear)]:
        sweep([(0,y,-.45,0),(0,y,-.12,w*.9),(0,y,.142,w),(0,y,h*.74,w*.61),(0,y,h*.952,w*.26),(0,y,h,0)],a,e,.56)
ball(O,(1.467,1.074,1.176),fox,head)
for i in [-1,1]:
    def tuft(P,a,f):
        sweep([(i*x,y,z,r) for x,y,z,r in P],a,head,f)
    tuft([(.77,-.21,-.38,.03),(1.16,-.31,-.287,.38),(1.471,-.28,-.226,.21),(1.678,-.233,-.11,0)],fox,.94)
    tuft([(.32,-.87,-.44,0),(.704,-.828,-.468,.241),(1.034,-.675,-.384,.323),(1.369,-.532,-.316,.182),(1.633,-.419,-.217,0)],milk,.79)
    tuft([(.594,-.727,-.615,0),(.96,-.627,-.578,.216),(1.263,-.54,-.607,.135),(1.481,-.41,-.612,0)],milk,.83)
    ball((.597*i,-.959,.013),(.294,.141,.347),red,head,(0,0,.32*i))
    ball((.597*i,-.994,.023),(.254,.161,.303),black,head,(0,0,.32*i))
    for x,z,r in [(-.064,.132,.056),(.041,.076,.021)]:
        ball((.597*i+x,-1.143+.32*i*x,z),(r,.026,r),shine,head)
    ball((.651*i,-.832,.469),(.235,.103,.127),milk,head,(-.35,.21*i,.29*i))
ball((0,-1.006,-.317),(.575,.236,.348),milk,head)
ball((0,-1.242,-.209),(.171,.091,.103),nose,head)
line([(0,-1.245,-.251),(0,-1.245,-.375)],.018,nose,head)
line([(-.234,-1.214,-.371),(-.127,-1.228,-.428),(0,-1.242,-.381),(.134,-1.23,-.424),(.267,-1.217,-.321)],.023,nose,head)
# uniform
cap=group((-.16,-.299,1.024),(.126,.174,-.115),head)
block(O,(.947,.808,.154),deep,.085,cap,cyl=True)
ball((0,0,.211),(1.044,.902,.321),sea,cap)
ball((0,-.589,-.085),(.984,.676,.091),deep,cap)
ball((0,-.584,-.06),(.981,.672,.09),sea,cap)
line([(.924*sin(u),-.804*cos(u),.019) for u in [-1.5,-1,-.5,0,.5,1,1.5]],.028,gold,cap)
ball((0,-.869,.167),(.24,.066,.225),gold,cap)
block((0,-.938,.171),(.144,.015,.091),deep,.012,cap)
line([(-.134,-.956,.243),(0,-.958,.154),(.134,-.956,.243)],.014,gold,cap)
ball((0,0,.525),(.089,.081,.037),trim,cap)
b.ops.mesh.primitive_plane_add(size=200)
put(b.context.object,'Peach',O,mat('Peach','EFAF91'))
s.world=b.data.worlds.new('Studio');s.world.color=(.42,.31,.275)
def aim(o,p):
    o.rotation_euler=(V(p)-o.location).to_track_quat('-Z','Y').to_euler()
def light(p,size,power,c):
    b.ops.object.light_add(type='AREA',location=p)
    o=b.context.object;o.data.shape='DISK';o.data.size=size;o.data.energy=power;o.data.color=c;aim(o,(0,0,2.4))
light((-4,-5,8),5,930,(1,.865,.754))
light((4,-5,4.5),4,470,(.8,.925,1))
light((2,3,7),3,1050,(1,.639,.36))
b.ops.object.camera_add(location=(3.63,-17,5.77))
s.camera=b.context.object;aim(s.camera,(.43,0,2.49))
s.camera.data.type='ORTHO';s.camera.data.ortho_scale=6.84
s.render.engine='CYCLES';s.cycles.device='CPU';s.cycles.samples=64;s.cycles.use_denoising=True
s.render.resolution_x=s.render.resolution_y=1024;s.render.resolution_percentage=100
s.view_settings.view_transform='AgX';s.view_settings.look='AgX - Medium High Contrast'
s.render.image_settings.file_format='PNG'
import os
s.render.filepath=os.path.abspath('result.png')
b.ops.render.render(write_still=True)
