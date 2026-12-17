import bpy as b, math as m, os
from mathutils import Vector as V
from math import sin,cos,pi
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene
s.render.engine='CYCLES'
s.cycles.device='CPU'
s.cycles.samples=40
s.cycles.use_denoising=True
s.render.resolution_x=s.render.resolution_y=512
s.render.resolution_percentage=100
s.view_settings.view_transform='AgX'
s.view_settings.look='AgX - Medium High Contrast'
def mat(name,c,metal=0,r=.28,coat=.25):
 a=b.data.materials.new(name);a.use_nodes=True
 p=a.node_tree.nodes.get('Principled BSDF')
 for k,v in [('Base Color',(*c,1)),('Metallic',metal),('Roughness',r),('Coat Weight',coat),('Coat Roughness',.17)]:p.inputs[k].default_value=v
 return a
teal=mat('Lagoon | baked enamel',(.005,.238,.252),.18,.245,.42)
gold=mat('Honey brass',(.86,.46,.122),.86,.235)
cream=mat('Vanilla porcelain',(1,.814,.53))
ink=mat('Obsidian glass',(.005,.009,.017),.12,.115,.55)
orange=mat('Tangerine lacquer',(1,.196,.017))
dark=mat('Deep petrol',(.006,.075,.089),.35)
white=mat('Pearl',(1,1,1))
floor=mat('Warm white sweep',(.78,.76,.69),0,.72,0)
def finish(o,n,a):
 o.name=n;o.data.name=n;o.data.materials.append(a)
 for f in o.data.polygons:f.use_smooth=True
 return o
def ball(n,c,d,a,rot=0,taper=0):
 b.ops.mesh.primitive_uv_sphere_add(segments=64,ring_count=40,location=c)
 o=b.context.object
 for v in o.data.vertices:
  x,y,z=v.co
  v.co=(x*d[0],y*d[1]*(1-taper*x),z*d[2]*(1-taper*x))
 o.rotation_euler.y=-rot
 return finish(o,n,a)
def align(o,vec):
 o.rotation_mode='QUATERNION';o.rotation_quaternion=V(vec).to_track_quat('Z','Y')
 return o
def rod(n,p,q,r,a,bev=.025):
 p,q=V(p),V(q)
 b.ops.mesh.primitive_cylinder_add(vertices=64,radius=r,depth=(q-p).length,location=(p+q)/2)
 o=align(finish(b.context.object,n,a),q-p)
 mod=o.modifiers.new('Rolled edge','BEVEL');mod.width=bev;mod.segments=4
 o.modifiers.new('Normals','WEIGHTED_NORMAL')
 return o
def ring(n,c,axis,R,r,a):
 b.ops.mesh.primitive_torus_add(major_radius=R,minor_radius=r,major_segments=80,minor_segments=20,location=c)
 return align(finish(b.context.object,n,a),axis)
ball('Hull',(0,0,1.59),(1.49,1.045,1.11),teal,-.08)
ball('Crown',(-.85,0,2.55),(1.025,.957,1.015),teal)
# fitted oval breast plate on the hull
verts=[];faces=[]
def bibpoint(u,t):
 a=u*1.16*cos(t);b=u*1.029*sin(t)
 r=m.hypot(a,b);f=sin(r)/r if r else 1
 x=-1.505*(cos(.53)*cos(r)-sin(.53)*a*f)
 y=1.060*b*f
 z=-1.125*(sin(.53)*cos(r)+cos(.53)*a*f)
 return (x*cos(.08)+z*sin(.08),y,1.59-x*sin(.08)+z*cos(.08))
verts.append(bibpoint(0,0))
for i in range(1,49):
 for j in range(128):
  verts.append(bibpoint(i/48,j*pi/64))
  k=1+(i-1)*128+j;l=1+(i-1)*128+(j+1)%128
  faces.append((0,l,k) if i==1 else (k-128,l-128,l,k))
mesh=b.data.meshes.new('Bib');mesh.from_pydata(verts,[],faces);ob=b.data.objects.new('Bib',mesh);s.collection.objects.link(ob);finish(ob,'Ivory bib',cream)
ob.modifiers.new('Lip','SOLIDIFY').thickness=.03
for side,label in [(-1,'Port '),(1,'Starboard ')]:
 def pt(x,y,z):return (x,y*side,z)
 axis=V(pt(-.564,.826,.055)).normalized()
 c=V((-.85,0,2.55))+axis*.96
 align(ball(label+'eye surround',c,(.264,.264,.068),dark),axis)
 ring(label+'eye bezel',c+axis*.036,axis,.213,.028,gold)
 align(ball(label+'eye',c+axis*.045,(.198,.198,.105),ink),axis)
 ball(label+'glint',c+axis*.139+V(pt(-.054,-.044,.068)),(.036,)*3,white)
 ball(label+'wing piping',pt(.285,.901,1.686),(1.054,.212,.614),gold,.166,.42)
 ball(label+'wing shield',pt(.285,.93,1.686),(1.033,.225,.591),teal,.166,.42)
 for i in range(3):
  ball(label+'primary '+str(i),pt(.515-i*.081,1.086-i*.011,1.922-i*.214),(.795-i*.058,.102,.166),teal,.24-i*.075,.52)
 ball(label+'shoulder',pt(-.221,1.102,1.727),(.456,.145,.47),teal,.08,.16)
 rod(label+'pivot',pt(-.33,1.215,1.77),pt(-.33,1.26,1.77),.091,gold,.014)
 ball(label+'pivot cap',pt(-.33,1.261,1.77),(.076,.024,.076),gold)
 ball(label+'tail plume',pt(1.68,.308,1.88),(.908,.248,.141),teal,.474,-.31)
 rod(label+'leg',pt(-.074,.482,.153),pt(.012,.482,.822),.089,gold)
 rod(label+'anklet',pt(-.064,.482,.159),pt(-.05,.482,.292),.125,gold)
 ball(label+'foot',pt(-.135,.482,.116),(.303,.188,.111),gold)
 for j in [-1,0,1]:
  toe=ball(label+'toe '+str(j),pt(-.419,.482+.142*j,.085),(.389-.065*abs(j),.091,.085),gold)
  toe.rotation_euler.z=-side*j*.384
ball('Tail fan center',(1.721,0,2.015),(1.012,.286,.155),teal,.55,-.25)
ball('Lower bill',(-1.941,0,2.382),(.367,.277,.116),orange,.064,-.39)
ball('Smile',(-1.968,0,2.462),(.372,.279,.031),dark,.018,-.41)
ball('Upper bill',(-1.972,0,2.535),(.398,.311,.165),orange,.068,-.48)
# winding key
N=V((-.50,-.866,0)).normalized();U=V((.866,-.50,0)).normalized();Z=V((0,0,1))
A=Z*cos(.32)+U*sin(.32);B=U*cos(.32)-Z*sin(.32)
P=V((.669,0,2.377))
def shaft(n,h,k,r,a):rod(n,P+A*h,P+A*k,r,a)
shaft('Key gasket',-.16,.143,.248,dark)
shaft('Brass socket',.108,.232,.21,gold)
shaft('Socket rim',.198,.251,.176,gold)
shaft('Spindle',.14,1.116,.096,gold)
shaft('Ferrule',.786,.94,.144,gold)
for i in [-1,1]:ring('Key bow '+str(i),P+A*1.19+i*B*.355,N,.348,.079,gold)
ball('Key hub',P+A*1.147,(.126,)*3,gold)
cherry=mat('Deep cherry | baked enamel',(.37,.009,.024),.18,.245,.42)
for label in ['Port ','Starboard ']:
 for piece in ['wing shield','shoulder','primary 0','primary 1','primary 2']:
  b.data.objects[label+piece].data.materials[0]=cherry
# Follow the shoulder's curved lower edge. Sink each ivory lens into the enamel.
shoulder=b.data.objects['Port shoulder']
b.context.view_layer.update()
for j,deg in enumerate([222,259,296],1):
 t=m.radians(deg)
 x=.64*cos(t);z=.64*sin(t);y=-m.sqrt(1-x*x-z*z)
 p=V((.456*x,.145*y*(1-.16*x),.47*z*(1-.16*x)))
 n=V(((x+.16*(y*y+z*z)/(1-.16*x))/.456,y/(.145*(1-.16*x)),z/(.47*(1-.16*x)))).normalized()
 center=shoulder.matrix_world@p
 normal=shoulder.matrix_world.to_3x3()@n
 align(ball('Port ivory inlay '+str(j),center-normal*.009,(.063,.063,.019),cream),normal)
toy=list(s.objects)
b.ops.mesh.primitive_plane_add(size=200)
ground=finish(b.context.object,'Studio',floor)
s.world=b.data.worlds.new('Daylight');s.world.use_nodes=True
s.world.node_tree.nodes.get('Background').inputs[0].default_value=(.58,.67,.8,1)
s.world.node_tree.nodes.get('Background').inputs[1].default_value=.46
def aim(o,target):o.rotation_euler=(V(target)-o.location).to_track_quat('-Z','Y').to_euler()
def light(n,p,w,size,color,height):
 b.ops.object.light_add(type='AREA',location=p)
 o=b.context.object;o.name=n;o.data.energy=w;o.data.shape='RECTANGLE';o.data.size=size;o.data.size_y=height;o.data.color=color;aim(o,(0,0,1.6))
light('Softbox',(-4,-4,7),640,4,(1,.895,.77),3)
light('Strip',(3,2,6),850,3,(1,.92,.76),1.5)
light('Fill',(3,-5,4),240,2,(.72,.91,1),4)
b.ops.object.camera_add(location=(-5.8,-10,5.07))
s.camera=b.context.object;aim(s.camera,(.135,0,1.956));s.camera.data.type='ORTHO';s.camera.data.ortho_scale=5.31
s.render.filepath=os.path.abspath('revised.png')
b.ops.render.render(write_still=True)
if s.cycles.samples>6:
 b.ops.object.select_all(action='DESELECT')
 for o in toy:o.select_set(True)
 b.context.view_layer.objects.active=toy[0]
 b.ops.wm.save_as_mainfile(filepath=os.path.abspath('revised.blend'))
 b.ops.export_scene.gltf(filepath=os.path.abspath('revised.glb'),export_format='GLB',use_selection=True,export_apply=True)
