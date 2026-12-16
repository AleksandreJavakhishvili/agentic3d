"""Maestro Pip, second edition. Run with Blender 4.5 in background mode. Pass -- preview for a studio proof."""
import bpy, math, os, sys, struct, json
from math import sin,cos,pi,radians as rad
from mathutils import Vector, Quaternion
from pathlib import Path
out=Path(__file__).resolve().parent
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
sc.render.fps=30
sc.frame_start=0
sc.frame_end=60
bpy.context.preferences.filepaths.save_version=0
def paint(name,h,m=0,r=.34):
    a=bpy.data.materials.new(name)
    a.use_nodes=True
    col=tuple(((int(h[i:i+2],16)/255+.055)/1.055)**2.4 for i in (0,2,4))+(1,)
    a.diffuse_color=col
    a.metallic=m
    a.roughness=r
    bs=a.node_tree.nodes.get('Principled BSDF')
    for k,v in [('Base Color',col),('Metallic',m),('Roughness',r),('Coat Weight',.22),('Coat Roughness',.23)]:bs.inputs[k].default_value=v
    return a
claret=paint('Deep burgundy | enamel','781333',.23,.26)
lap=paint('Mulberry | satin','A32C4B',.25)
ink=paint('Obsidian','0A1327',.15,.24)
black=paint('Onyx | glass','090919',.08,.16)
gold=paint('Polished brass','F5B950',.71,.24)
pale=paint('Champagne','FFDA82',.63,.26)
bronze=paint('Antique brass','A55A21',.61)
iv=paint('Warm porcelain','FFF1CE',.03,.32)
white=paint('Milk glass','FFFCED',0,.22)
red=paint('Cherry lacquer','C51D3C',.14,.25)
wine=paint('Burgundy','741732',.18)
blush=paint('Peach','F59370')
amber=paint('Marigold','FF991D',.22)
parts={}
def node(name,p=None,pos=(0,0,0),rot=(0,0,0)):
    o=bpy.data.objects.new(name,None)
    sc.collection.objects.link(o)
    o.parent=p
    o.location=Vector(pos)*.001
    o.rotation_euler=tuple(map(rad,rot))
    o.empty_display_size=.004
    return o
def mesh(n,p,m,v,f,pos=(0,0,0)):
    d=bpy.data.meshes.new(n)
    d.from_pydata([tuple(x*.001 for x in pt) for pt in v],[],f)
    d.materials.append(m)
    for pol in d.polygons:pol.use_smooth=True
    d.update()
    o=bpy.data.objects.new(n,d)
    sc.collection.objects.link(o)
    o.location=Vector(pos)*.001
    o.parent=p
    parts.setdefault(p,[]).append(o)
    return o
def rings(n,p,m,rows,pos=(0,0,0),caps=True):
    k=len(rows[0])
    f=[(i+j,i+(j+1)%k,i+(j+1)%k+k,i+j+k) for i in range(0,k*(len(rows)-1),k) for j in range(k)]
    if caps:f.extend([tuple(reversed(range(k))),tuple(range(k*(len(rows)-1),k*len(rows)))])
    return mesh(n,p,m,[pt for row in rows for pt in row],f,pos)
def lat(n,p,m,pos,profile,aspect=1,N=48):
    return rings(n,p,m,[[(r*cos(t*2*pi/N),aspect*r*sin(t*2*pi/N),z) for t in range(N)] for z,r in profile],pos)
def oval(n,p,m,pos,s,rot=(0,0,0),k=32):
    x,y,z=s
    o=lat(n,p,m,pos,[(z*sin(t),x*cos(t)) for t in [i*(pi-.003)/k for i in range(-k//2,k//2+1)]],y/x,k)
    o.rotation_euler=tuple(map(rad,rot))
    return o
def axis(o,d):
    o.rotation_mode='QUATERNION'
    o.rotation_quaternion=Vector((0,0,1)).rotation_difference(Vector(d).normalized())
    return o
def rod(n,p,m,a,b,r,edge=.45,r2=None):
    d=Vector(b)-Vector(a)
    h=d.length
    r2=r if r2 is None else r2
    e=min(edge,h*.4,r*.5,r2*.5)
    return axis(lat(n,p,m,a,[(0,r-e),(.29*e,r-.29*e),(e,r),(h-e,r2),(h-.29*e,r2-.29*e),(h,r2-e)],N=32),d)
def tube(n,p,m,pts,r,K=10):
    rows=[]
    a=list(map(Vector,pts))
    closed=(a[-1]-a[0]).length<1e-5
    u=None
    for i,c in enumerate(a):
        d=(a[min(len(a)-1,i+1)]-a[max(0,i-1)]).normalized()
        if closed and i in (0,len(a)-1):d=(a[1]-a[-2]).normalized()
        if u==None:u=d.orthogonal()
        u=(u-d*d.dot(u)).normalized()
        v=d.cross(u)
        radius=r[i] if isinstance(r,list) else r
        rows.append([c+radius*(u*cos(j*2*pi/K)+v*sin(j*2*pi/K)) for j in range(K)])
    return rings(n,p,m,rows,caps=not closed)
def hoop(n,p,m,c,rx,ry,r,vertical=False):
    x,y,z=c
    return tube(n,p,m,[(x+rx*cos(t),y if vertical else y+ry*sin(t),z+ry*sin(t) if vertical else z) for t in [2*pi*j/64 for j in range(65)]],r,14)
def arc(n,p,m,fn,r):
    tube(n,p,m,[fn(i/24) for i in range(25)],r)
root=node('Pip')
for s,l in [(-1,'R'),(1,'L')]:
    foot=node('shoe_'+l,root,(s*15,-4,0),(0,0,s*11))
    lat('Stacked sole',foot,ink,(0,0,0),[(0,10),(.18,11),(1,11.6),(3,11.6),(4,11)],1.55)
    hoop('Welt',foot,gold,(0,0,3.5),11.25,17.5,.6)
    lat('Patent leather',foot,claret,(0,0,0),[(3.6,11.2),(5,11.6),(8,11.45),(10,10.6),(12,9),(13,6),(13.4,2)],1.51)
    oval('Heel',foot,claret,(0,5,11),(9.9,10,6))
    rod('Buckle',foot,gold,(0,-6,12),(0,-6,14),3)
    rod('Shin',root,ink,(s*15,1,12),(s*13,1,45),8,1,9)
    for z,m,h,r in [(15,bronze,4,8.6),(17,gold,2,9),(21,lap,13,9.1),(22,pale,1,9.3),(32,gold,3,9.6)]:
        rod('Gaiter',root,m,(s*14.6,1,z),(s*14.6,1,z+h),r)
    oval('Knee',root,bronze,(s*14,1,36),(9,9,8))
    rod('Rivet',root,gold,(s*14,-7,36),(s*14,-9,36),4)
oval('Hip casing',root,ink,(0,0,45),(26,21,12))
body=node('Waist pivot',root,(0,0,44))
lat('Dinner jacket',body,claret,(0,0,0),[(-5,22),(-4,28),(-2,31),(2,32),(10,31),(24,28),(36,27),(43,29),(47,28),(50,24),(53,16)],.81,64)
hoop('Braid',body,gold,(0,0,0),31.7,25.7,1.15)
hoop('Fine braid',body,pale,(0,0,3),32,25.9,.4)
for s in [-1,1]:
    oval('Coattail',body,claret,(s*14,16,2),(14,6,25),(-20,-s*15,0))
    for z in [11,21,31]:
        y=-25.2+(z-11)*.15
        oval('Button',body,gold,(s*9,y,z),(2.35,1.6,2.35))
oval('Shirt',body,iv,(0,-21,36),(14,4.6,17))
for s in [-1,1]:
    oval('Satin lapel',body,lap,(s*13,-21,36),(5,4,18),(0,s*32,0))
    arc('Piping',body,gold,lambda t:(s*(4+18*t),-25.3+.45*t,21+30*t),.65)
for z in (26,32):oval('Stud',body,ink,(0,-25.5,z),(1.45,1,1.45))
rod('Collar',body,gold,(0,0,51),(0,0,58),17)
for s in [-1,1]:
    oval('Bow',body,red,(s*9,-28,45),(8,5.5,8),(0,s*15,0))
    oval('Fold',body,wine,(s*8,-33,45),(4,1,1.2))
oval('Knot',body,red,(0,-32,45),(5.5,5,6))
oval('Pin',body,pale,(0,-36.8,45),(2.3,.8,2.3))
head=node('Neck pivot',body,(0,0,54))
oval('Helmet',head,claret,(0,0,30),(43,35,36),k=80)
def face(x,z,k=1):
    return (x,-35*math.sqrt(max(.001,k*k-(x/43)**2-((z-30)/36)**2)),z)
rows=[]
for f in [.00001]+[i/32 for i in range(1,33)]+[1.006,1.01]:
    row=[]
    for j in range(128):
        t=2*pi*j/128
        x=36*cos(t)*f
        z=27+f*sin(t)*(26-10*math.exp(-(cos(t)*3.7)**2) if sin(t)>0 else 24)
        row.append(face(x,z,1.024 if f<1 else (1.019 if f==1 else 1.011 if f<1.01 else .994)))
    rows.append(row)
# front-facing inset
rings('Porcelain mask',head,iv,list(reversed(rows)),caps=False)
for s in [-1,1]:
    x=s*15.3
    y=face(x,30,1.025)[1]
    oval('Eye rim',head,bronze,(x,y,30),(6.2,2.9,8.1),(0,0,s*18))
    oval('Eye',head,black,(x,y-.8,30),(5.75,3.7,7.6),(0,0,s*18))
    oval('Catchlight',head,white,(x-.7,y-4.15,33),(1.75,.8,1.85))
    oval('Spark',head,white,(x+2,y-4.25,28.6),(.8,.5,.8))
    oval('Rouge',head,blush,face(s*24,20,1.025),(5,1,2.9),(16,0,s*36))
    arc('Eyebrow',head,ink,lambda t:face(s*(9+12*t),41+2.9*sin(t*pi)+s*(t-1)*2,1.039),[.26+1.27*sin(pi*i/24)**.5 for i in range(25)])
    for x1,x2,r,m in [(39,43,11,bronze),(42,45,10,gold),(44,46,7,lap),(46,47,4,pale)]:
        rod('Escapement',head,m,(x1*s,0,30),(x2*s,0,30),r)
    rod('Slot',head,bronze,(47*s,-1.7,28.3),(47*s,1.7,31.7),.65)
oval('Smile',head,wine,(0,-35,18),(7,3.6,4.4))
oval('Lower bill',head,amber,(0,-36,16),(5.8,4,2.7))
oval('Bill',head,amber,(0,-36.5,21),(8.9,7,4.5),(-9,0,0))
hat=node('Top hat',head,(0,0,60),(4,-8,-6))
lat('Brim',hat,ink,(0,0,0),[(-2,27),(-1,31),(0,32),(2,32),(3,31),(3.5,26)],.92)
hoop('Bound edge',hat,gold,(0,0,1),32,29.44,.85)
lat('Crown',hat,claret,(0,0,0),[(2,21),(6,21),(18,23.5),(20,23.5),(21,22),(21.5,19)],.92)
lat('Ribbon',hat,red,(0,0,0),[(3,21.6),(4,22),(10,22.6),(11,22.3)],.92)
hoop('Ribbon trim',hat,pale,(0,0,11),22.35,20.6,.55)
hoop('Crown trim',hat,gold,(0,0,19),23.45,21.6,.6)
rod('Medal',hat,gold,(0,-19,11),(0,-22.4,11),10.1)
rod('Medal inset',hat,ink,(0,-22.4,11),(0,-23,11),9.15)
# Raised five-point insignia with a polished bevel and alternating facets.
def outline(r,y):
    return [(r*(.46 if j%2 else 1)*sin(j*pi/5),y,
             11+r*(.46 if j%2 else 1)*cos(j*pi/5)) for j in range(10)]
verts=outline(8.7,-22.9)+outline(8.7,-23.9)+outline(8.05,-24.35)+[(0,-25.85,11)]
faces=[tuple(range(10))]
for i in range(10):
    j=(i+1)%10
    for k in [0,10]:
        faces.append((k+i,k+10+i,k+10+j,k+j))
    faces.append((20+i,30,20+j))
star=mesh('Stella | five point',hat,gold,verts,faces)
star.data.materials.append(paint('Sun gold','FFCF46',.49,.26))
for poly in star.data.polygons:
    poly.use_smooth=False
    if poly.index and poly.index%3==0:
        poly.material_index=1
key=node('Clock key',hat,(0,0,21),(0,0,12))
for a,b,r,m in [(0,2,8,bronze),(1,4,6,gold),(3,14,3.4,gold),(6,8,4,pale)]:
    rod('Socket',key,m,(0,0,a),(0,0,b),r)
for s in [-1,1]:
    hoop('Key bow',key,gold,(s*10.6,0,15),10.4,8.9,2.65,True)
rod('Boss',key,pale,(0,3,15),(0,-3,15),4.3)
oval('Garnet',key,red,(0,-3,15),(2.6,1.3,2.6))
arms=[]
for s in [1,-1]:
    mount=node('Shoulder',body,(s*26,0,40),(0,0,0 if s==1 else 180))
    up=node('Upper sleeve',mount)
    lo=node('Elbow',up,(24,0,0))
    hand=node('Wrist',lo,(24,0,0))
    arms.append((up,lo,hand))
    oval('Ball joint',mount,bronze,(0,0,0),(10,10,10))
    rod('Sleeve',up,claret,(1,0,0),(21,0,0),10.7,2,7.7)
    for x,r,m in [(3,11,gold),(6,10.4,lap),(18,8.5,gold)]:
        rod('Band',up,m,(x,0,0),(x+1.6,0,0),r)
    oval('Hinge',lo,bronze,(0,0,0),(7,7,7))
    rod('Pivot',lo,gold,(0,-8,0),(0,8,0),4)
    rod('Sleeve',lo,claret,(3,0,0),(20,0,0),7.1,1,9)
    for a,b,r,m in [(14,15,9,pale),(17,20,9.45,gold),(20,24,8,iv)]:
        rod('Cuff',lo,m,(a,0,0),(b,0,0),r)
    oval('Cufflink',lo,red,(22,-s*8,0),(1.7,1,1.7))
    if s==1:
        oval('Glove',hand,iv,(7,0,0),(8.9,8,9))
        for i in [-1,0,1]:
            oval('Finger',hand,white,(11,-4,4.6*i),(5.6,4.6,3.25))
        oval('Thumb',hand,white,(6,-6,4),(4,4,6),(0,32,0))
        baton=node('baton',hand,(10,0,0))
        rod('Grip',baton,ink,(0,0,-14),(0,0,13),2.7)
        oval('Counterweight',baton,gold,(0,0,-14),(3.7,3.7,4.2))
        rod('Ferrule',baton,gold,(0,0,10),(0,0,16),3,.5,2.3)
        rod('Baton shaft',baton,white,(0,0,15),(0,0,86),1.96,.35,1.05)
        oval('Tip',baton,pale,(0,0,86),(1.55,1.55,1.85))
    else:
        oval('Palm',hand,iv,(7,0,0),(9,8,5.9))
        for i in range(4):
            a=(10,(i-1.5)*3.5,0)
            b=(21-abs(i-1)*1.65,(i-1.5)*5.1,3+abs(i-1))
            rod('Finger',hand,white,a,b,2.65,1.7,2.3)
            oval('Tip',hand,white,b,(2.3,2.3,2.3))
        oval('Thumb',hand,white,(7,6,5),(4,4,7),( -24,22,0))
# Periodic Hermite curves, sampled at 30 Hz
def beat(t,values):
    t%=60
    times=[0,7,12,16,24,30,37,42,46,54,60]
    v=values+[values[0]]
    i=next(i for i in range(10) if t<times[i+1])
    def slope(j):
        j%=10
        a,b,c=v[j-1 if j else 9],v[j],v[j+1]
        return 0 if (c-b)*(b-a)<=0 else (c-a)/(times[j+1]-(times[j-1] if j else -6))
    h=times[i+1]-times[i]
    u=(t-times[i])/h
    return v[i]+(v[i+1]-v[i])*u*u*(3-2*u)+h*u*(1-u)*((1-u)*slope(i)-u*slope(i+1))
def turn(o,x,y,z):
    o.rotation_euler=tuple(map(rad,(x,y,z)))
    o.keyframe_insert(data_path='rotation_euler',frame=f)
for f in range(61):
    t=f*pi/30
    b=lambda d:beat(f-d,[.72,1,0,.19,.49,.67,.88,.08,.25,.45])
    sway=sin(t-.4)
    turn(body,3.5-5*b(2),3*sway,5*cos(t))
    turn(head,12-16*b(2),-4*sway,8*sin(t+.45))
    stroke=lambda d:beat(f-d,[.72,1,0,.19,.49,.60,.79,.235,.35,.51])
    up,lo,hand=arms[0]
    turn(up,0,47-46*stroke(-2),-27+8*sway)
    turn(lo,0,-30-12*stroke(-1),-31-7*sway)
    turn(hand,0,6-12*stroke(0),0)
    turn(baton,17,53-22*stroke(0),53)
    up,lo,hand=arms[1]
    turn(up,0,49-26*b(4)-9*sway,23)
    turn(lo,0,-35-21*b(5)-8*sway,32+12*sway)
    turn(hand,15*sway,-12+14*cos(2*t),4)
sc.frame_set(0)
for area in bpy.context.screen.areas:
    if area.type=='VIEW_3D':
        space=area.spaces.active
        space.clip_start=.001
        space.region_3d.view_distance=.36
        space.region_3d.view_location=(.017,0,.1)
        space.region_3d.view_rotation=Quaternion((1,0,0),rad(80))
        space.shading.color_type='MATERIAL'
        space.overlay.show_overlays=False
bpy.ops.wm.save_as_mainfile(filepath=str(out/'result.blend'))
# Collapse each rigid group for playback, keeping all separate turned parts in the source.
bpy.ops.object.select_all(action='DESELECT')
for p,objs in parts.items():
    name=p.name
    p.name='pivot '+name
    for o in objs:o.select_set(True)
    bpy.context.view_layer.objects.active=objs[0]
    bpy.ops.object.join()
    o=objs[0]
    o.name=name
    o.data.name=name
    o.select_set(False)
bpy.ops.export_scene.gltf(filepath=str(out/'result.glb'),export_format='GLB',export_yup=True,export_animation_mode='SCENE',export_frame_range=True,export_force_sampling=True,export_optimize_animation_size=True,export_extras=False,export_cameras=False,export_lights=False)
# Some exporter versions split scene animation by object. Reuse the binary
# accessors verbatim and reindex the channel samplers into a single timeline.
path=out/'result.glb'
raw=path.read_bytes()
end=20+struct.unpack_from('<I',raw,12)[0]
doc=json.loads(raw[20:end])
clip=dict(name='Pip | Two downbeats',samplers=[],channels=[])
for anim in doc['animations']:
    for ch in anim['channels']:
        ch['sampler']+=len(clip['samplers'])
        clip['channels'].append(ch)
    clip['samplers'].extend(anim['samplers'])
doc['animations']=[clip]
data=json.dumps(doc,separators=(',',':')).encode()
data+=b' '*(-len(data)%4)
path.write_bytes(struct.pack('<4sIII4s',b'glTF',2,20+len(data)+len(raw)-end,len(data),b'JSON')+data+raw[end:])
assert all(doc['accessors'][s['input']]['min']==[0] and doc['accessors'][s['input']]['max']==[2] for s in clip['samplers'])
assert {m['name'] for m in doc['meshes']} >= {'shoe_L','shoe_R','baton'}
if 'preview' in sys.argv:
    sc.render.engine='CYCLES'
    sc.cycles.samples=5
    sc.cycles.use_denoising=True
    sc.world=bpy.data.worlds.new('Studio')
    sc.world.color=(.34,.39,.48)
    def aim(o,pos,target=(0,0,.103)):
        o.location=pos
        o.rotation_euler=(Vector(target)-Vector(pos)).to_track_quat('-Z','Y').to_euler()
    for pos,w,size in [((-.25,-.29,.4),3,.23),((.35,-.14,.24),1.6,.18),((.03,.2,.34),4,.2)]:
        bpy.ops.object.light_add(type='AREA')
        o=bpy.context.object
        aim(o,pos)
        o.data.energy=w
        o.data.size=size
    bpy.ops.object.camera_add()
    sc.camera=bpy.context.object
    sc.camera.data.type='ORTHO'
    sc.camera.data.ortho_scale=.32
    sc.render.resolution_x=920
    sc.render.resolution_y=704
    sc.render.resolution_percentage=100
    for i,pos in [(7,(.24,-.6,.23)),(12,(0,-.6,.15))]:
        sc.frame_set(i)
        aim(sc.camera,pos,(.026,0,.1))
        sc.render.filepath=str(out/f'proof{i}.png')
        bpy.ops.render.render(write_still=True)

# Round-trip the delivered binary and sample its world-space motion.
bpy.ops.wm.read_factory_settings(use_empty=True)
sc=bpy.context.scene
sc.render.fps=30
bpy.ops.import_scene.gltf(filepath=str(path))
objects=[o for o in sc.objects if o.type=='MESH']
stick=sc.objects['baton']
tip=max(stick.data.vertices,key=lambda v:v.co.z).co.copy()
def pose(i):
    sc.frame_set(i//4,subframe=(i%4)/4)
    return {o.name:o.matrix_world.copy() for o in objects}
start=pose(0)
zs=[(start[o.name]@Vector(c)).z for o in objects for c in o.bound_box]
heights=[]
for i in range(241):
    state=pose(i)
    for name in (start if i==240 else ('shoe_L','shoe_R')):
        assert all((a-b).length<1e-5 for a,b in zip(start[name],state[name])),name
    heights.append((state['baton']@tip).z*1000)
first,second=[max(h)-min(h) for h in (heights[:121],heights[120:])]
print('Bounds in mm',min(zs)*1000,max(zs)*1000,'excursions',first,second,'ratio',second/first)
print('Tip heights every 0.1 s', [round(x,1) for x in heights[::12]])
assert .4 <= second/first <= .7
