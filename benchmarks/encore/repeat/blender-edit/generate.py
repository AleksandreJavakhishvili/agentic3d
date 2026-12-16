"""Maestro Piccolo, Second Edition. Run with Blender 4.5 in background mode. Optional -- preview"""
import bpy as b, math, sys, os
from math import sin,cos,pi,radians as rad
from mathutils import Vector as V
os.chdir(os.path.dirname(os.path.abspath(__file__)))
b.ops.wm.read_factory_settings(use_empty=True)
S=b.context.scene
S.unit_settings.length_unit='MILLIMETERS'
S.render.fps=30
S.frame_start=0
S.frame_end=60
def mat(name,h,m=0,r=.3):
    a=b.data.materials.new(name)
    a.use_nodes=True
    c=tuple(((int(h[i:i+2],16)/255+.055)/1.055)**2.4 for i in (0,2,4))+(1,)
    a.diffuse_color=c
    a.metallic=m
    a.roughness=r
    n=a.node_tree.nodes.get('Principled BSDF')
    for k,v in [('Base Color',c),('Metallic',m),('Roughness',r)]:n.inputs[k].default_value=v
    return a
wine=mat('Burgundy enamel','76152f',.24,.22)
lap=mat('Claret satin','aa3550',.25,.32)
black=mat('Patent leather','0b1427',.13,.21)
gold=mat('Polished brass','f4ad45',.66,.24)
light=mat('Champagne inlay','ffda81',.5,.23)
bronze=mat('Antique brass','a65a29',.55)
iv=mat('Porcelain','fff2d4')
skin=mat('Warm biscuit','ffdaa4',.03,.38)
white=mat('Glint','ffffff')
ink=mat('Espresso','221728',.05,.24)
pink=mat('Rouge','f78867',0,.43)
red=mat('Vermilion lacquer','cf253b',.15)
ruby=mat('Garnet','811634',.23)
def obj(p,n,q,data=None,a=(0,0,0)):
    o=b.data.objects.new(n,data)
    S.collection.objects.link(o)
    o.parent=p
    o.location=V(q)*.001
    o.rotation_euler=[rad(x) for x in a]
    if not data:o.empty_display_size=.004
    return o
def mesh(p,n,c,vs,fs,q=(0,0,0),a=(0,0,0)):
    d=b.data.meshes.new(n)
    d.from_pydata([V(v)*.001 for v in vs],[],fs)
    d.materials.append(c)
    d.update()
    for f in d.polygons:f.use_smooth=len(f.vertices)<=4
    return obj(p,n,q,d,a)
def turn(p,n,c,q,profile,y=1,a=(0,0,0),N=48):
    vs=[];fs=[]
    for j,(z,r) in enumerate(profile):
        for i in range(N):
            t=i*2*pi/N
            vs.append((r*cos(t),r*y*sin(t),z))
            if j:
                k=j*N+i;l=j*N+(i+1)%N
                fs.append((k-N,l-N,l,k))
    fs+=[list(reversed(range(N))),list(range(len(vs)-N,len(vs)))]
    return mesh(p,n,c,vs,fs,q,a)
def ball(p,n,c,q,r,a=(0,0,0)):
    x,y,z=(r,r,r) if type(r)!=tuple else r
    m=28 if x>=30 else 10
    return turn(p,n,c,q,[(z*sin(t),x*cos(t)) for t in [(i-m)*1.569/m for i in range(2*m+1)]],y/x,a,3*m+6)
def disc(p,n,c,q,r,h,a=(0,0,0),y=1):
    e=min(h*.32,r*.2)
    return turn(p,n,c,q,[(z-h/2,w) for z,w in [(0,r-e),(e*.3,r-e*.3),(e,r),(h-e,r),(h-e*.3,r-e*.3),(h,r-e)]],y,a)
def tube(p,n,c,pts,r,closed=False):
    vs=[];fs=[];N=12
    for j,v in enumerate(pts):
        t=(V(pts[(j+1)%len(pts)] if closed or j<len(pts)-1 else v)-V(pts[j-1] if j or closed else v)).normalized()
        if not j:u=t.orthogonal()
        w=t.cross(u).normalized();u=w.cross(t).normalized()
        for i in range(N):
            f=2*pi*i/N
            vs.append(V(v)+(u*cos(f)+w*sin(f))*(r[j] if isinstance(r,list) else r))
            if j or closed:
                k=j*N+i;l=j*N+(i+1)%N
                fs.append(((k-N)%(N*len(pts)),(l-N)%(N*len(pts)),l,k))
    if not closed:fs.extend([list(reversed(range(N))),list(range(len(vs)-N,len(vs)))])
    return mesh(p,n,c,vs,fs)
def ring(p,n,c,q,r,w,y=1):
    x0,y0,z=q
    return tube(p,n,c,[(x0+r*cos(i*pi/36),y0+y*r*sin(i*pi/36),z) for i in range(72)],w,True)
def curve(p,n,c,pts,r):
    def at(t):
        v=list(map(V,pts))
        while len(v)>1:v=[x.lerp(y,t) for x,y in zip(v,v[1:])]
        return v[0]
    return tube(p,n,c,[at(i/24) for i in range(25)],[r(i/24) for i in range(25)] if callable(r) else r)
front=(90,0,0)
root=obj(None,'Maestro Piccolo',(0,0,0))
for s in (-1,1):
    x=s*14
    boot=obj(root,'Ankle',(x,0,0),a=(0,0,s*11))
    turn(boot,'shoe_L' if s==1 else 'shoe_R',black,(0,-6,0),[(0,12),(1,13),(4,13.3),(5,12.5),(9,12.8),(12,11.7),(15,8.8),(16,5),(16.3,.2)],1.49)
    ring(boot,'Welt',bronze,(0,-6,4),12.9,.72,1.49)
    ball(boot,'Instep',black,(0,0,14),(11,13,9))
    disc(boot,'Spat',iv,(0,0,20),10.6,9)
    ring(boot,'Binding',gold,(0,0,24),10.4,1)
    disc(boot,'Buckle',gold,(0,-12,16),4,2,(65,0,0))
    turn(boot,'Breeches',wine,(0,0,22),[(0,9),(6,10),(19,11),(31,10)])
    tube(boot,'Braid',gold,[(s*9.5,-3,25),(s*10.2,-3,43)],.85)
body=obj(root,'Waist pivot',(0,0,48))
turn(body,'Frock coat',wine,(0,0,0),[(-7,25),(-6,28),(-4,29),(1,28),(12,24),(19,23),(34,26),(43,28),(48,26),(53,17),(55,11)],.8)
ring(body,'Hem',gold,(0,0,-4),28.6,1.15,.8)
ring(body,'Hem filigree',light,(0,0,-1),28,.46,.8)
disc(body,'Sash',black,(0,0,14),24.5,6,y=.82)
disc(body,'Clasp',gold,(0,-20,14),4.6,2,front)
disc(body,'Clasp stone',red,(0,-21,14),2.8,2,front)
ball(body,'Shirt',iv,(0,-19,41),(11,4,12))
for s in (-1,1):
    ball(body,'Silk lapel',lap,(s*9,-20,39),(5,3,14),(0,s*29,0))
    curve(body,'Lapel piping',gold,[(s*15,-21,49),(s*7,-24,37),(s*2,-22,27)],.8)
    for z,y in [(23,-18),(30,-19),(37,-20)]:
        ball(body,'Button',light,(s*10,y,z),(2.25,1.8,2.25))
    ball(body,'Bow',red,(s*6,-25,47),(6,4,5),(0,-s*15,0))
ball(body,'Bow knot',ruby,(0,-28,47),4)
disc(body,'Collar',gold,(0,0,56),15,8)
# Winder
key=obj(body,'Mainspring',(0,20,40),a=(0,59,0))
disc(body,'Winding socket',gold,(3,20,41),8,7,front)
disc(key,'Axle',bronze,(0,0,31),4,62)
for z,r,h in [(17,7,9),(24,5,3),(54,6,5),(62,7,10)]:disc(key,'Ferrule',gold,(0,0,z),r,h)
for s in (-1,1):
    tube(key,'Key bow',gold,[(s*10.8+10.9*cos(i*pi/32),0,72+12*sin(i*pi/32)) for i in range(64)],3.25,True)
disc(key,'Pin',light,(0,-4,66),4,3,front)
# porcelain head
head=obj(body,'Nod',(0,0,58))
ball(head,'Helmet',wine,(0,1,37),(41,34,39))
ball(head,'Bezel',gold,(0,-7,36),(39,33,36))
ball(head,'Face',skin,(0,-10,36),(37.6,32,34))
for s in (-1,1):
    for i in range(3):
        q=(s*(37-i*1.6),-5,41-i*10)
        ball(head,'Wig roll',iv,q,(8,12,8))
        disc(head,'Curl',light,(q[0],-16,q[2]),3.6,2,front)
        disc(head,'Curl inset',bronze,(q[0],-17,q[2]),1.65,1,front)
    eye=obj(head,'Expression',(s*13,-39.6,37),a=(0,0,s*17))
    ball(eye,'Eye',ink,(0,0,0),(4.35,2.5,6.3))
    ball(eye,'Catchlight',white,(-1,-2.2,2),1.32)
    ball(eye,'Spark',iv,(1.3,-2.35,-1.7),.52)
    curve(eye,'Eyebrow',ink,[(-s*5,1,10),(0,-1,16+s*2),(s*7,2,11+s*2)],lambda t:.35+1.45*sin(pi*t)**.6)
    ball(head,'Blush',pink,(s*22,-34.6,29),(5.2,1,2.8),(-13,0,s*33))
    curve(head,'Handlebar',ink,[(0,-41,26),(s*6,-45,31),(s*14,-37,19),(s*20,-35,29)],lambda t:.18+5*(1-t)**.6)
ball(head,'Smile',ruby,(0,-38.5,21),(6,1.8,4),(-22,0,0))
ball(head,'Tongue',pink,(0,-39.8,20),(3,.7,1.45))
ball(head,'Nose',skin,(0,-43,30),(5,4.6,4))
hat=obj(head,'Shako',(0,0,61),a=(-4,-6,0))
disc(hat,'Cap band',ruby,(0,0,5),36,12,y=.94)
turn(hat,'Crown',wine,(0,0,0),[(8,36),(16,41),(19,42),(22,40),(25,32),(27,18),(27.6,.1)],.94)
for z,r,w in [(0,36,1.5),(9,37,1.4),(19,41.7,1.1)]:ring(hat,'Gold cord',gold,(0,0,z),r,w,.94)
bill=obj(hat,'Visor',(0,-24,0),a=(8,0,0))
disc(bill,'Peak',black,(0,0,0),33,3,y=.66)
ring(bill,'Edging',light,(0,0,0),32.7,.95,.66)
# Raised, die-struck star on a recessed enamel field
disc(hat,'Cockade rim',gold,(0,-38.5,13),12.2,4,front)
disc(hat,'Cockade enamel',wine,(0,-40.5,13),10.9,2,front)
star_gold=mat('Star gold','ffcb46',.48,.26)
points=[]
for i in range(10):
    theta=pi/2+i*pi/5
    r=10.35 if i%2==0 else 4.85
    points.append((r*cos(theta),r*sin(theta)))
verts=[(x,y,z) for z in (0,1.25) for x,y in points]+[(0,0,3.6)]
faces=[tuple(reversed(range(10)))]
for i in range(10):
    j=(i+1)%10
    faces.extend([(i,j,j+10,i+10),(i+10,j+10,20)])
star=mesh(hat,'Five-point star',star_gold,verts,faces,(0,-41.35,13),front)
for poly in star.data.polygons:poly.use_smooth=False
bevel=star.modifiers.new('Rolled edge','BEVEL')
bevel.width=.00016
bevel.segments=3
disc(hat,'Cap button',gold,(0,0,28),6,3)
arms={}
for s in (-1,1):
    x=s*26
    ball(body,'Epaulette',gold,(x,0,44),(12,12,6))
    for i in range(12):
        t=i*pi/6
        disc(body,'Fringe',light,(x+10*cos(t),10*sin(t),40),1.42,6)
    upper=obj(body,'Shoulder',(x,0,39))
    fore=obj(upper,'Elbow',(s*22,0,0))
    hand=obj(fore,'Wrist',(s*21,0,0))
    arms[s]=upper,fore,hand
    axis=(0,s*90,0)
    ball(upper,'Sleeve',wine,(s*9,0,0),(15,9.5,9.5))
    ball(fore,'Hinge',bronze,(0,0,0),7.9)
    disc(fore,'Bolt',light,(0,-7,0),4,2,front)
    turn(fore,'Sleeve',wine,(0,0,0),[(1,6),(5,7.6),(16,9),(18,8)],1,axis)
    for d,c,r,h in [(12,gold,9,2),(16,gold,9.5,3),(20,iv,8,4)]:
        disc(fore,'Cuff',c,(s*d,0,0),r,h,axis)
    ball(hand,'Glove',iv,(s*7,0,0),(9,8,9))
    for i in range(3):ball(hand,'Finger',iv,(s*(12+(4 if s==1 else 0)),-2,5-i*4.8),(5 if s<0 else 8,5,3.65))
    ball(hand,'Thumb',iv,(s*6,-5,5),(5,5,6))
    if s<0:
        turn(hand,'baton',iv,(-8,0,0),[(-15,1.8),(10,2.1),(14,2.25),(72,1.32),(75,1.2),(76,.4)],1,axis)
        for d,r,h,c in [(-13,3,5,gold),(13,3,6,gold),(18,2.6,3,red),(71,1.8,3,gold)]:
            disc(hand,'Baton trim',c,(-8-d,0,0),r,h,axis)
        ball(hand,'Baton tip',red,(-83,0,0),2.35)
def pose(o,x,y,z):
    o.rotation_euler=tuple(map(rad,(x,y,z)))
    o.keyframe_insert(data_path='rotation_euler',frame=f)
for f in range(61):
    t=pi*(f-9)/30
    def beat(offset):
        q=t-offset
        return .5+.5*cos(2*q+.48*sin(2*q+.8))
    k=beat(0)
    # Blend the stroke amplitudes smoothly across the two upbeats.
    strength=.91+.22*sin(pi/2*cos(t))
    d=k*strength
    pose(body,2+4*beat(.16),-3*cos(t-.4),9+4*sin(t))
    pose(head,1+9*beat(.32),4*sin(t+.3),5+6*cos(t))
    u,e,h=arms[-1]
    a=-16-25*beat(-.32)*strength
    b1=50-31*beat(-.12)*strength
    pose(u,0,a,26+5*sin(t))
    pose(e,0,b1,6)
    pose(h,0,66-85*d-a-b1,0)
    u,e,h=arms[1]
    pose(u,0,34+14*sin(t-.8),-23+9*cos(t))
    pose(e,0,-58+18*cos(t+.6)+9*beat(.36),-22)
    pose(h,0,16*sin(t-.3),-6)
S.frame_set(12)
b.ops.wm.save_as_mainfile(filepath=os.path.abspath('result.blend'))
b.ops.export_scene.gltf(filepath=os.path.abspath('result.glb'),export_format='GLB',export_animation_mode='ACTIVE_ACTIONS',export_force_sampling=True,export_yup=True)
if 'preview' in sys.argv:
    S.render.engine='CYCLES'
    S.cycles.samples=5
    S.render.resolution_x=S.render.resolution_y=680
    S.render.resolution_percentage=100
    S.world=b.data.worlds.new('Studio')
    S.world.color=(.45,.5,.6)
    S.view_settings.view_transform='AgX'
    def aim(o,v):
        o.location=v
        o.rotation_euler=(V((0,0,.107))-V(v)).to_track_quat('-Z','Y').to_euler()
    b.ops.object.camera_add()
    S.camera=b.context.object
    aim(S.camera,(.48,-1.1,.42))
    S.camera.data.type='ORTHO'
    S.camera.data.ortho_scale=.34
    for v,w in [((-.25,-.3,.44),4),((.4,-.2,.18),1.5),((.1,.25,.35),5)]:
        b.ops.object.light_add(type='AREA')
        o=b.context.object
        aim(o,v)
        o.data.energy=w
        o.data.shape='DISK'
        o.data.size=.25
    for f in (8,21,37,53):
        S.frame_set(f)
        S.render.filepath=os.path.abspath(str(f)+'.png')
        b.ops.render.render(write_still=True)

# Validate the exported binary in glTF coordinates, independently of the scene.
def verify():
    import numpy as np,struct,json
    from mathutils import Quaternion
    raw=open('result.glb','rb').read()
    end=20+struct.unpack_from('<I',raw,12)[0]
    g=json.loads(raw[20:end])
    assert all('uri' not in buf for buf in g['buffers'])
    assert len(g['animations'])==1 and 'cameras' not in g and 'images' not in g
    assert 'KHR_lights_punctual' not in g.get('extensionsUsed',[])
    def read(i):
        a=g['accessors'][i]
        view=g['bufferViews'][a['bufferView']]
        off=end+8+view.get('byteOffset',0)+a.get('byteOffset',0)
        n={'SCALAR':1,'VEC3':3,'VEC4':4}[a['type']]
        return np.frombuffer(raw,'<f4',a['count']*n,off).reshape(-1,n)
    anim=g['animations'][0]
    rot={}
    for ch in anim['channels']:
        sm=anim['samplers'][ch['sampler']]
        assert ch['target']['path']=='rotation'
        assert np.allclose(read(sm['input']).ravel(),np.arange(61)/30)
        values=read(sm['output'])
        assert np.allclose(values[0],values[-1],atol=1e-6)
        rot[ch['target']['node']]=values
    nodes=g['nodes']
    pos={}
    for i,node in enumerate(nodes):
        if 'mesh' in node:
            m=g['meshes'][node['mesh']]
            pos[i]=read(m['primitives'][0]['attributes']['POSITION'])
    assert {'shoe_L','shoe_R','baton'} <= {m['name'] for m in g['meshes']}
    track={}
    def walk(i,parent):
        node=nodes[i]
        assert 'scale' not in node and 'matrix' not in node
        x,y,z,w=rot[i][frame] if i in rot else node.get('rotation',[0,0,0,1])
        T=np.array(Quaternion((w,x,y,z)).to_matrix().to_4x4())
        T[:3,3]=node.get('translation',[0,0,0])
        T=parent@T
        if i in pos:
            P=np.einsum('ij,kj->ik',pos[i],T[:3,:3])+T[:3,3]
            assert np.isfinite(P).all()
            bounds.append([P[:,1].min(),P[:,1].max()])
            if node['name'] in ['shoe_L','shoe_R','baton','Baton tip']:
                track.setdefault(node['name'],[]).append(P)
        for child in node.get('children',[]):walk(child,T)
    heights=[]
    for frame in range(61):
        bounds=[]
        for i in g['scenes'][0]['nodes']:walk(i,np.eye(4))
        heights.append(np.max(bounds))
    for name in ['shoe_L','shoe_R']:
        shoe=np.array(track[name])
        assert np.max(abs(shoe-shoe[0]))==0 and abs(shoe[:,:,1].min())<1e-7
    tip=np.array(track['Baton tip']).mean(1)[:-1]
    shaft=np.array(track['baton'])
    local=pos[next(i for i,n in enumerate(nodes) if n['name']=='baton')]
    tip_ring=local[:,1] > local[:,1].max()-1e-6
    for label,path in [('finial',np.array(track['Baton tip']).mean(1)),
                       ('shaft',shaft[:,tip_ring].mean(1))]:
        spans=[np.ptp(path[start:start+31,1]) for start in (0,30)]
        ratio=spans[1]/spans[0]
        print(label,'excursions mm',np.array(spans)*1000,'ratio',ratio)
        assert .4 <= ratio <= .7
    y=tip[:,1]
    beats=np.where((y<np.roll(y,1))&(y<np.roll(y,-1)))[0]
    print('Height mm',min(heights)*1000,max(heights)*1000,'beats',beats,'tip range mm',1000*y.min(),1000*y.max())
    view=V((.48,.313,1.1)).normalized()
    right=V((0,1,0)).cross(view).normalized()
    projected=(np.array(track['baton'])-[0,.107,0])@np.array([right,view.cross(right)]).T
    print('Baton minimum frame clearance mm',1000*(.17-abs(projected).max()))
    assert len(beats)==2 and abs(projected).max()<.17
verify()
