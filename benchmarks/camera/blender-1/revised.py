import bpy, math
from math import sin,cos,pi
from mathutils import Vector
b=bpy
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene
def material(name,color,metal=0,rough=.3,coat=0):
 m=b.data.materials.new(name);m.diffuse_color=(*color,1);m.use_nodes=True
 p=m.node_tree.nodes.get('Principled BSDF')
 for key,v in [('Base Color',m.diffuse_color),('Metallic',metal),('Roughness',rough),('Coat Weight',coat),('Coat Roughness',.12)]:p.inputs[key].default_value=v
 return m
gold=material('Warm brushed gold',(.88,.495,.155),.91,.315,.055)
blue=material('Midnight enamel',(.006,.021,.064),.48,.215,.32)
navy=material('Indigo grip',(.008,.022,.049),.12,.41)
silver=material('Brushed platinum',(.64,.693,.76),.88,.255)
bright=material('Polished bevels',(.8,.85,.91),.94,.14)
black=material('Carbon',(.007,.009,.014),.33,.29)
gun=material('Graphite anodized',(.043,.055,.076),.8,.25)
red=material('Vermilion lacquer',(.79,.018,.009),.31,.19,.44)
glass=material('Optical cobalt',(.006,.023,.059),.51,.085,.58)
teal=material('Anti reflective coating',(.014,.104,.138),.55,.12,.56)
deep=material('Pupil',(.001,.003,.009),.23,.08,.55)
floor=material('Porcelain',(.67,.701,.74),0,.64)
def finish(o,name,m,r=0):
 o.name=name;o.data.name=name;o.data.materials.append(m)
 for p in o.data.polygons:p.use_smooth=True
 if r:
  mod=o.modifiers.new('Edge radius','BEVEL');mod.width=r;mod.segments=5;mod.harden_normals=True
 mod=o.modifiers.new('Normals','WEIGHTED_NORMAL');mod.keep_sharp=True
 return o
def mesh(name,verts,faces,m,r=0):
 d=b.data.meshes.new(name);d.from_pydata(verts,[],faces);d.update()
 o=b.data.objects.new(name,d);s.collection.objects.link(o);return finish(o,name,m,r)
def box(n,xyz,d,m,r):
 b.ops.mesh.primitive_cube_add(size=1,location=xyz);o=b.context.object;o.dimensions=d;b.ops.object.transform_apply(location=False,rotation=False,scale=True)
 return finish(o,n,m,r)
def slab(n,x,y,z,w,d,h,rad,m,bevel,front=False):
 v=[]
 for H in (-h/2,h/2):
  for i,(a,c) in enumerate([(1,1),(-1,1),(-1,-1),(1,-1)]):
   for j in range(17):
    t=(i+j/16)*pi/2;X=a*(w/2-rad)+rad*cos(t);Y=c*(d/2-rad)+rad*sin(t)
    v.append((X,Y,H))
 k=len(v)//2
 o=mesh(n,v,[tuple(reversed(range(k))),tuple(range(k,2*k))]+[(i,(i+1)%k,(i+1)%k+k,i+k) for i in range(k)],m,bevel)
 o.location=x,y,z
 if front:o.rotation_euler.x=pi/2
 return o
def cyl(n,x,y,z,R,D,m,r=.01,axis='Y'):
 b.ops.mesh.primitive_cylinder_add(vertices=128,radius=R,depth=D,location=(x,y,z),rotation={'Y':(pi/2,0,0),'Z':(0,0,0),'X':(0,pi/2,0)}[axis])
 return finish(b.context.object,n,m,r)
def ribs(n,x,y,z,R,h,num,w,m,front=True):
 v=[];f=[]
 for i in range(num):
  t=i*2*pi/num;k=len(v)
  for H in (-h/2,h/2):
   for u,a in [(-.012,-w),(.012,-w),(.012,w),(-.012,w)]:
    v.append(((R+u)*cos(t)-a*sin(t),(R+u)*sin(t)+a*cos(t),H))
  for face in [(3,2,1,0),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)]:f.append(tuple(k+j for j in face))
 o=mesh(n,v,f,m,.004);o.location=x,y,z
 if front:o.rotation_euler.x=pi/2
for n,z,w,d,h,r,m,e in [
 ('Base shoe',.076,4.77,1.52,.152,.39,silver,.047),
 ('Base gasket',.166,4.74,1.49,.042,.38,black,.009),
 ('Enamel housing',1.222,4.8,1.56,2.09,.41,blue,.066),
 ('Shoulder trim',2.283,4.81,1.57,.072,.414,silver,.018),
 ('Top plate',2.672,4.8,1.56,.71,.41,gold,.078)]:
 slab(n,0,0,z,w,d,h,r,m,e)
slab('Palm rest',-1.66,-.755,1.218,.73,.34,1.95,.16,navy,.105)
for i in range(10):
 box('Grip flute %02d'%i,(-1.88+.049*i,-.923,1.22),(.023,.022,1.61),navy,.01)
for i in [-1,1]:
 cyl('Strap socket',2.402*i,0,2.47,.145,.054,black,.01,'X')
 cyl('Strap pin',2.465*i,0,2.47,.085,.105,silver,.012,'X')
 cyl('Strap stud',2.525*i,0,2.47,.136,.048,bright,.014,'X')
def top(n,x,y,z,R,h,m,r=.01):return cyl(n,x,y,z,R,h,m,r,'Z')
for n,z,R,h,m in [('Dial seat',3.044,.44,.065,black),('Winding wheel',3.16,.423,.19,silver),('Wheel crown',3.258,.386,.024,bright),('Wheel inset',3.27,.332,.015,silver),('Wheel spindle',3.281,.094,.013,gun)]:
 top(n,-1.81,.065,z,R,h,m,.006)
ribs('Dial knurl',-1.81,.065,3.16,.426,.152,84,.009,silver,False)
for n,z,R,h,m,r in [('Release socket',3.052,.307,.084,silver,.024),('Button well',3.094,.252,.032,black,.009),('Shutter release',3.156,.217,.136,red,.046)]:top(n,-.955,-.163,z,R,h,m,r)
slab('Accessory mount',.31,.09,3.046,.84,.71,.06,.065,gun,.014)
for x in [-.018,.638]:box('Shoe rail',(x,.09,3.1),(.175,.7,.067),silver,.016)
top('Sync terminal',.31,.09,3.08,.081,.018,bright,.006)
def window(n,x,z,w,h,y,d,r,m):
 slab(n,x,y,z,w,h,d,r,m,min(.013,d*.3),True)
for n,w,h,y,d,r,m in [('Finder bezel',1.01,.536,-.803,.116,.112,silver),('Finder mask',.92,.453,-.866,.059,.085,black),('Finder optic',.758,.341,-.897,.024,.06,glass),('Finder prism',.566,.259,-.91,.012,.045,teal),('Sight',.475,.215,-.917,.008,.04,glass)]:
 window(n,1.492,2.664,w,h,y,d,r,m)
window('Meter frame',-.383,2.666,.615,.329,-.8,.085,.067,gun)
window('Meter glass',-.383,2.666,.552,.262,-.849,.026,.044,deep)
for j in range(9):box('Meter louvers',(-.59+.052*j,-.865,2.666),(.016,.012,.21),gun,.005)
for n,R,y,m in [('Indicator rim',.105,-.8,silver),('Ready light',.078,-.827,red)]:cyl(n,.656,y,2.666,R,.043,m)
X=.227;Z=1.325
def lens(n,y,R,h,m,r=.012):cyl(n,X,-y,Z,R,h,m,r)
for args in [
 ('Mount seal',.804,1.145,.13,black,.031),('Bayonet',.895,1.122,.148,silver,.036),('Bayonet shoulder',.986,1.04,.088,bright,.018),
 ('Distance ring',1.054,.993,.111,gun,.014),('Chrome band',1.115,1.003,.037,silver,.008),('Focus sleeve',1.297,.989,.339,black,.025),
 ('Front band',1.48,.97,.073,silver,.014),('Filter adapter',1.553,.904,.102,gun,.017),('Lip',1.609,.881,.036,bright,.008),
 ('Face ring',1.635,.849,.045,black,.01)]:lens(*args)
ribs('Focus ring ridges',X,-1.3,Z,.99,.282,144,.011,gun)
def ring(n,R,y,r,m):
 b.ops.mesh.primitive_torus_add(major_radius=R,minor_radius=r,major_segments=128,minor_segments=12,location=(X,-y,Z),rotation=(pi/2,0,0));finish(b.context.object,n,m)
ring('Fine silver inlay',.79,1.657,.008,silver)
for i in range(5):ring('Optical baffle',.693-i*.026,1.659,.013,gun if i%2==0 else black)
def dome(n,R,y,h,m):
 b.ops.mesh.primitive_uv_sphere_add(segments=96,ring_count=48,location=(X,-y,Z));o=b.context.object;o.scale=(R,h,R);finish(o,n,m)
dome('Objective',.563,1.653,.129,glass)
ring('Coating edge',.46,1.725,.009,teal)
dome('Inner element',.393,1.746,.072,teal)
dome('Iris',.352,1.779,.067,glass)
dome('Entrance pupil',.239,1.819,.046,deep)

for name,height in [('Upper gold rivet',1.925),('Lower gold rivet',1.663)]:
 cyl(name,1.87,-.799,height,.073,.056,gold,.025)
b.ops.object.select_all(action='SELECT')
b.ops.export_scene.gltf(filepath=b.path.abspath('revised.glb'),export_format='GLB',export_apply=True,use_selection=True)
b.ops.mesh.primitive_plane_add(size=200);finish(b.context.object,'Studio sweep',floor)
s.world=b.data.worlds.new('Softbox studio');s.world.use_nodes=True;s.world.node_tree.nodes['Background'].inputs[0].default_value=(.22,.25,.32,1)
def aim(o,point):o.rotation_euler=(Vector(point)-o.location).to_track_quat('-Z','Y').to_euler()
def light(n,p,w,a,d,target=(0,0,1.4)):
 b.ops.object.light_add(type='AREA',location=p);o=b.context.object;o.name=n;o.data.energy=w;o.data.shape='RECTANGLE';o.data.size=a;o.data.size_y=d;aim(o,target)
light('Key',(-4,-4,7),680,4,4)
light('Fill',(5,-4,4),460,3,4)
light('Rim',(1,3,6),850,4,2)
light('Strip',(-5,1,3),190,1,4)
# Dark studio card controls the floor reflection in the objective.
b.ops.mesh.primitive_plane_add(size=2,location=(2.3,-5,.28),rotation=(pi/2,0,0))
card=b.context.object
card.name='Lens reflection flag'
card.scale=(5,1.44,1)
card.visible_camera=False
card.visible_shadow=False
card.visible_diffuse=False
card.visible_transmission=False
card.data.materials.append(black)
light('Glass catchlight',(2.6,-6,2.6),38,1.25,.26,(X,-1.75,Z))
b.ops.object.camera_add(location=(-6.45,-11.7,5.92));cam=b.context.object;s.camera=cam;aim(cam,(0,-.25,1.49));cam.data.type='ORTHO';cam.data.ortho_scale=5.98
s.render.engine='CYCLES';s.cycles.device='CPU';s.cycles.samples=32;s.cycles.use_denoising=True
s.cycles.use_adaptive_sampling=False
s.render.resolution_x=s.render.resolution_y=512;s.render.resolution_percentage=100
s.view_settings.look='AgX - Medium High Contrast'
s.render.filepath='revised.png'
s.render.image_settings.file_format='PNG';s.render.use_file_extension=True

b.context.preferences.filepaths.save_version=0
b.ops.wm.save_as_mainfile(filepath='revised.blend')
b.ops.render.render(write_still=True)
