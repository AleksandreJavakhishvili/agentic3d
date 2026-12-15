import bpy as b, math as m, os
from mathutils import Vector as V
from math import pi,cos,sin
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene
s.render.engine='CYCLES'
s.cycles.samples=40
s.cycles.use_denoising=True
s.cycles.max_bounces=6
s.render.resolution_x=s.render.resolution_y=1024
s.render.resolution_percentage=100
s.render.image_settings.file_format='PNG'
s.view_settings.look='AgX - Medium High Contrast'
s.world=b.data.worlds.new('Studio fill')
s.world.use_nodes=True
s.world.node_tree.nodes['Background'].inputs[0].default_value=(.47,.51,.56,1)
s.world.node_tree.nodes['Background'].inputs[1].default_value=.56
def mat(name,rgb,metal=0,rough=.32,coat=0):
    a=b.data.materials.new(name); a.use_nodes=True
    p=a.node_tree.nodes.get('Principled BSDF')
    for k,val in [('Base Color',(*rgb,1)),('Metallic',metal),('Roughness',rough),('Coat Weight',coat),('Coat Roughness',.19)]:
        p.inputs[k].default_value=val
    return a
teal=mat('Petrol vitreous enamel',(.013,.103,.111),.32,.24,.32)
gold=mat('Satin brass',(.75,.446,.157),.92,.31)
gold.node_tree.nodes['Principled BSDF'].inputs['Anisotropic'].default_value=.52
dark=mat('Graphite',(.016,.021,.021),.2,.42)
liner=mat('Porcelain',(.94,.854,.68),0,.3)
floor=mat('Almond sweep',(.81,.729,.595),0,.76)
Z=V((0,0,1)); Y=V((0,1,0)); X=V((1,0,0))
def group(name):
    global col
    col=b.data.collections.new(name);s.collection.children.link(col)
def obj(name,data,loc,axis=Z):
    o=b.data.objects.new(name,data);col.objects.link(o);o.location=loc
    o.rotation_euler=axis.to_track_quat('Z','Y').to_euler()
    return o
def lathe(name,c,axis,profile,a,inside=None,start=999,n=96):
    verts=[];faces=[]
    for r,h in profile:
        verts.extend((r*cos(i*2*pi/n),r*sin(i*2*pi/n),h) for i in range(n))
    for j in range(len(profile)-1):
        for i in range(n):
            k=j*n+i;l=j*n+(i+1)%n
            faces.append((k,l,l+n,k+n))
    mesh=b.data.meshes.new(name);mesh.from_pydata(verts,[],faces);mesh.materials.append(a)
    if inside:mesh.materials.append(inside)
    for p in mesh.polygons:
        p.use_smooth=True
        if p.index>=start*n:p.material_index=1
    return obj(name,mesh,c,axis)
def cyl(name,c,axis,r,length,a,bevel=.012):
    h=length/2;d=min(bevel,h*.95,r*.6)
    prof=[(0,-h)]
    for sign in (-1,1):
        for i in range(6):
            t=(i/5-(sign<0))*pi/2
            prof.append((r-d+d*cos(t),sign*(h-d)+d*sin(t)))
    return lathe(name,c,axis,prof+[(0,h)],a)
def tube(name,points,r,a):
    cu=b.data.curves.new(name,'CURVE');cu.dimensions='3D';cu.resolution_u=32;cu.bevel_depth=r;cu.bevel_resolution=5
    sp=cu.splines.new('BEZIER');sp.bezier_points.add(len(points)-1)
    for p,v in zip(sp.bezier_points,points):
        p.co=v;p.handle_left_type=p.handle_right_type='AUTO'
    cu.materials.append(a);o=obj(name,cu,V());o.rotation_euler=(0,0,0);return o
def ring(name,c,u,r,d,a):
    return lathe(name,c,u,[(r+d*cos(i*pi/12),d*sin(i*pi/12)) for i in range(25)],a)
group('01   Plinth and swivel')
B=-.42*X; A=B+.78*Z; E=V((-2.04,0,3.55)); T=V((.98,0,5.32))
cyl('Non-slip foot',B+.04*Z,Z,1.165,.08,dark)
cyl('Brass reveal',B+.094*Z,Z,1.219,.062,gold)
lathe('Spun base',B,Z,[(0,.12),(1.21,.12),(1.235,.125),(1.245,.144),(1.244,.19),(1.234,.22),(1.21,.244),(1.17,.263),(1.1,.28),(.9,.31),(.6,.334),(.36,.34),(0,.34)],teal)
for z,r,h,a in [(.35,.36,.04,gold),(.398,.29,.062,teal),(.495,.188,.15,gold),(.564,.193,.03,dark),(.659,.158,.18,teal)]:
    cyl('Swivel',B+z*Z,Z,r,h,a)
D=V((-.82,.57,0)).normalized()
cyl('Cable gland',B+D*1.25+.18*Z,D,.063,.15,dark)
tube('Power lead',[B+D*1.27+.18*Z,B+D*1.56+.08*Z,(-2.12,1.08,.032),(-3.02,.63,.032),(-3.17,-.36,.032),(-2.36,-1.29,.032),(-2.25,-2.05,.032),(-4.8,-2.45,.032),(-7,-3,.032)],.032,dark)
group('02   Links')
def link(p,q,r,offset,a):
    u=(q-p).normalized(); side=Y.cross(u)
    c=(p+q)/2+offset*side
    L=(q-p).length
    cyl('Link',c,u,r,L-.24,a)
    for sign in [-1,1]:
        cyl('Ferrule',c+sign*(L/2-.235)*u,u,r+.017,.2,gold)
        cyl('Collar',c+sign*(L/2-.365)*u,u,r+.005,.026,dark)
link(A,E,.078,.114,teal);link(A,E,.078,-.114,teal)
link(E,T,.103,-.074,teal);link(E,T,.034,.13,gold)
group('03   Bearings')
for p,r in [(A,.251),(E,.26),(T,.213)]:
    cyl('Hinge housing',p,Y,r,.365,teal,.032)
    for sign in [-1,1]:
        u=sign*Y
        for h,rad,length,a in [(.184,.79,.026,dark),(.215,.722,.059,gold),(.245,.448,.014,dark),(.26,.388,.037,gold)]:
            cyl('Pivot',p+u*h,u,rad*r,length,a)
        ring('Turned edge',p+.244*u,u,.623*r,.005,gold)
        lathe('Allen recess',p+.279*u,u,[(0,0),(.145*r,0),(.145*r,.002),(0,.002)],dark,n=6)
group('04   Reflector')
U=V((.56,-.62,-.55)).normalized()
for h,r,l,a in [(.28,.133,.32,gold),(.437,.202,.062,dark),(.59,.295,.31,teal),(.73,.308,.08,gold)]:
    cyl('Lampholder',T+h*U,U,r,l,a)
for i in range(4):ring('Cooling fin',T+(.485+i*.044)*U,U,.294,.009,teal)
# Revolve a continuous cubic bell section, lining and rolled edge.
curve=[]
for segment in [[(.277,.758),(.67,.82),(.61,1.31),(.82,1.72)],[(.82,1.72),(.91,1.896),(1.045,2.095),(1.16,2.17)]]:
    for i in range(41):
        if curve and i==0:continue
        t=i/40
        curve.append(tuple(sum(x*y for x,y in zip(v,[(1-t)**3,3*t*(1-t)**2,3*t*t*(1-t),t**3])) for v in zip(*segment)))
prof=[(0,.758)]+curve+[(r-.036,h+.012) for r,h in reversed(curve)]+[(0,.77)]
lathe('Bell',T,U,prof,teal,liner,len(curve)+1,160)
ring('Rolled brass lip',T+2.177*U,U,1.142,.03,gold)
bulb=mat('Opal glass',(1,.9,.72))
bs=bulb.node_tree.nodes['Principled BSDF'];bs.inputs['Emission Color'].default_value=(1,.76,.49,1);bs.inputs['Emission Strength'].default_value=2
lathe('Opal globe',T+1.59*U,U,[(.355*sin(i*pi/48),-.355*cos(i*pi/48)) for i in range(49)],bulb)
group('05   Studio')
cyl('Sweep',-.06*Z,Z,100,.12,floor)
def light(name,c,target,energy,size,color=(1,1,1),width=None):
    d=b.data.lights.new(name,'AREA');d.energy=energy;d.size=size;d.color=color
    if width:d.shape='RECTANGLE';d.size_y=width
    obj(name,d,c,c-target)
light('Key',V((-4,-5,9)),A,940,4.5,(1,.92,.82),6)
light('Strip',V((6,-2,6)),E,630,2,(.83,.94,1),5)
light('Rim',V((-2,4,8)),E,1100,4,(1,.92,.79),3)
light('Warm pool',T+1.96*U,T+3*U,24,.68,(1,.72,.42))
cam=b.data.cameras.new('Catalogue');cam.type='ORTHO';cam.ortho_scale=7.52
v=V((4,-12,4.1))
s.camera=obj('Three quarters',cam,V((-.12,0,2.93))+v,v)
out=os.path.dirname(os.path.abspath(__file__))
s.render.filepath='//result.png'
b.context.preferences.filepaths.save_version=0
b.ops.wm.save_as_mainfile(filepath=os.path.join(out,'scene.blend'))
b.ops.render.render(write_still=True)
