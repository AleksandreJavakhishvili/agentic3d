import bpy as b, math as m
from mathutils import Vector
from math import pi, sin, cos
b.ops.object.select_all(action='SELECT')
b.ops.object.delete(use_global=False)
s=b.context.scene
s.render.engine='CYCLES'
s.cycles.device='CPU'
s.cycles.samples=32
s.cycles.use_denoising=True
s.render.resolution_x=s.render.resolution_y=512
s.render.resolution_percentage=100
s.view_settings.view_transform='AgX'
s.view_settings.look='AgX - Medium High Contrast'
def mat(name,c,metal=0,r=.3,coat=0):
 a=b.data.materials.new(name); a.use_nodes=True
 p=a.node_tree.nodes.get('Principled BSDF')
 for k,v in [('Base Color',(*c,1)),('Metallic',metal),('Roughness',r),('Coat Weight',coat),('Coat Roughness',.14)]:p.inputs[k].default_value=v
 a.diffuse_color=(*c,1)
 return a
blue=mat('Midnight enamel',(.012,.048,.128),.44,.255,.45)
edge=mat('Marine anodized',(.026,.087,.183),.65,.28)
silver=mat('Satin platinum',(.66,.71,.75),.87,.265)
bright=mat('Polished chrome',(.78,.82,.85),.94,.15)
black=mat('Graphite',(.014,.019,.029),.56,.295)
rubber=mat('Black vulcanite',(.006,.009,.014),.04,.42)
gun=mat('Titanium',(.078,.098,.13),.84,.24)
red=mat('Vermilion lacquer',(.75,.018,.009),.24,.22,.52)
glass=mat('Sapphire optical coating',(.005,.024,.047),.55,.095,.6)
iris=mat('Deep violet lens',(.009,.007,.024),.38,.08,.64)
cyan=mat('Anti reflective teal',(.012,.135,.17),.68,.18,.36)
floor=mat('Warm porcelain',(.68,.665,.63),0,.7)
def finish(o,n,a,bev=0):
 o.name=n;o.data.name=n;o.data.materials.append(a)
 for f in o.data.polygons:f.use_smooth=True
 if bev:
  q=o.modifiers.new('Rolled edges','BEVEL');q.width=bev;q.segments=5;q.limit_method='ANGLE';q.harden_normals=True
  q=o.modifiers.new('Weighted normals','WEIGHTED_NORMAL');q.keep_sharp=True
 return o
def mesh(n,v,f,a,bev=0):
 d=b.data.meshes.new(n);d.from_pydata(v,[],f);d.update()
 o=b.data.objects.new(n,d);s.collection.objects.link(o)
 return finish(o,n,a,bev)
def box(n,x,y,z,w,d,h,r,a,be=.025,bot=None):
 v=[]
 for yy in (y-d/2,y+d/2):
  for j,(u,t) in enumerate([(1,1),(-1,1),(-1,-1),(1,-1)]):
   R=bot if bot!=None and t<0 else r
   for i in range(13):
    ang=(j+i/12)*pi/2
    v.append((x+u*(w/2-R)+R*cos(ang),yy,z+t*(h/2-R)+R*sin(ang)))
 l=len(v)//2
 return mesh(n,v,[tuple(range(l)),tuple(reversed(range(l,2*l)))]+[(i,i+l,(i+1)%l+l,(i+1)%l) for i in range(l)],a,be)
def cyl(n,x,y,z,r,d,a,be=.015,up=False):
 b.ops.mesh.primitive_cylinder_add(vertices=112,radius=r,depth=d,location=(x,y,z),rotation=(0 if up else pi/2,0,0))
 return finish(b.context.object,n,a,be)
def ribs(n,x,y,z,r,h,w,count,a,up=False):
 v=[];f=[]
 for i in range(count):
  t=2*pi*i/count
  k=len(v)
  for l in [-h/2,h/2]:
   for u,p in [(-w/2,-w/2),(w/2,-w/2),(w/2,w/2),(-w/2,w/2)]:
    X=(r+u)*cos(t)-p*sin(t);Y=(r+u)*sin(t)+p*cos(t)
    v.append((x+X,y+Y,z+l) if up else (x+X,y-l,z+Y))
  for face in [(3,2,1,0),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)]:f.append(tuple(k+j for j in face))
 return mesh(n,v,f,a,w*.24)
box('Enamel chassis',0,0,-.405,6,1.86,2.71,.14,blue,.133,.48)
box('Shoulder trim',0,0,.947,5.995,1.85,.114,.052,silver,.038)
box('Upper carriage',0,0,1.423,6,1.86,.88,.47,blue,.115,.12)
box('Sole plate',0,0,-1.73,5.6,1.69,.2,.095,silver,.067)
box('Base pad',0,0,-1.829,5.23,1.47,.066,.03,rubber,.023)
for i in range(10):
 box('Grip flute %02d'%i,-2.55+i*.107,-.928,-.41,.054,.071,1.88,.026,edge,.021)
for x in [-3,3]:
 box('Strap anchor',x,.005,.48,.236,.56,.376,.1,silver,.06)
 for offset,radius,depth,material in [(.118,.152,.052,gun),(.177,.092,.093,silver),(.23,.134,.055,bright)]:
  stud=cyl('Strap stud',x+m.copysign(offset,x),0,.48,radius,depth,material,.013)
  stud.rotation_euler=(0,pi/2,0)
def finder(n,x,z,w,h):
 for suffix,y,d,scale,a in [(' rim',-.958,.18,0,silver),(' gasket',-1.05,.07,.108,rubber),(' bevel',-1.088,.039,.19,gun),(' optic',-1.111,.035,.253,glass)]:
  box(n+suffix,x,y,z,w-scale,d,h-scale,(.145-scale*.32),a,min(.016,d*.39))
finder('Viewfinder',2.02,1.353,1.16,.768)
finder('Rangefinder',-1.99,1.38,.801,.583)
box('Eyepiece surround',2.02,.954,1.353,1.12,.212,.755,.16,rubber,.048)
box('Eyepiece rim',2.02,1.064,1.353,.89,.06,.551,.1,gun,.021)
box('Eyepiece glass',2.02,1.098,1.353,.73,.03,.413,.071,glass,.013)
box('Film door seal',0,.914,-.394,5.53,.055,2.325,.244,rubber,.019)
box('Film door',0,.94,-.394,5.444,.072,2.244,.214,blue,.029)
box('Film window frame',-1.86,.991,-.38,.665,.086,1.314,.159,black,.032)
box('Film window',-1.86,1.037,-.38,.472,.028,1.102,.1,glass,.011)
for x,r,a,y in [(-1.27,.126,bright,-.958),(-1.27,.094,black,-1.001),(-1.27,.062,red,-1.037)]:
 cyl('Meter lamp',x,y,1.38,r,.076,a,.019)
def top(n,x,z,r,h,a,be=.02,y=0):
 cyl(n,x,y,z,r,h,a,be,True)
top('Selector socket',-2.12,1.88,.535,.092,black)
top('Selector collar',-2.12,1.946,.51,.082,bright)
top('Knurled selector',-2.12,2.098,.46,.275,silver,.029)
ribs('Selector reeding',-2.12,0,2.093,.462,.211,.029,80,silver,True)
top('Selector crown',-2.12,2.236,.378,.021,bright,.009)
top('Brushed inset',-2.12,2.247,.346,.021,silver,.01)
top('Shutter socket',-1.045,1.899,.347,.128,silver,.035,-.204)
top('Release gasket',-1.045,1.975,.278,.052,black,.014,-.204)
top('Shutter release',-1.045,2.043,.25,.165,red,.058,-.204)
X=.35;Z=-.22
def lens(n,dist,r,h,a,be=.018):
 cyl(n,X,-dist,Z,r,h,a,be)
def ring(n,dist,r,w,a):
 b.ops.mesh.primitive_torus_add(major_radius=r,minor_radius=w,major_segments=128,minor_segments=12,location=(X,-dist,Z),rotation=(pi/2,0,0))
 finish(b.context.object,n,a)
lens('Mount gasket',.962,1.456,.157,black,.06)
lens('Bayonet flange',1.061,1.409,.21,silver,.057)
lens('Mount shadow',1.18,1.308,.096,gun)
lens('Fixed tube',1.283,1.262,.193,silver,.036)
lens('Focus sleeve',1.546,1.225,.4,black,.04)
ribs('Focus grip ribs',X,-1.543,Z,1.229,.322,.038,144,gun)
lens('Focus lip',1.748,1.217,.067,bright,.021)
lens('Extension barrel',1.843,1.124,.16,gun,.023)
lens('Filter collar',1.947,1.09,.127,silver,.032)
lens('Front bezel',2.007,1.017,.094,black,.031)
ring('Machined rim',2.051,.967,.012,gun)
for i in range(5):ring('Baffle %02d'%i,2.054,.852-i*.03,.016,gun if i==0 else rubber)
lens('Objective',2.052,.713,.041,glass,.018)
ring('Optical edge',2.074,.66,.012,cyan)
lens('Inner optic',2.076,.575,.02,iris,.009)
ring('Iris surround',2.088,.478,.014,glass)
b.ops.mesh.primitive_uv_sphere_add(segments=112,ring_count=56,location=(X,-2.077,Z))
o=finish(b.context.object,'Convex front element',glass);o.scale=(.449,.134,.449)
cyl('Registration dot',X,-1.17,Z+1.354,.039,.023,red,.01)
b.ops.object.select_all(action='SELECT')
for o in s.objects:o.select_set(True)
b.ops.export_scene.gltf(filepath=b.path.abspath('first.glb'),use_selection=True,export_apply=True)
b.ops.mesh.primitive_plane_add(size=200,location=(0,0,-1.862))
finish(b.context.object,'Studio sweep',floor)
# Keep the pale background luminous while flagging its reflection in the glass.
nodes=floor.node_tree.nodes
links=floor.node_tree.links
surface=nodes.get('Principled BSDF')
ray=nodes.new('ShaderNodeLightPath')
mix=nodes.new('ShaderNodeMixRGB')
mix.inputs[1].default_value=(.635,.625,.61,1)
mix.inputs[2].default_value=(.145,.16,.19,1)
links.new(ray.outputs['Is Glossy Ray'],mix.inputs[0])
links.new(mix.outputs[0],surface.inputs['Base Color'])
surface.inputs['Emission Color'].default_value=(.91,.935,1,1)
gain=nodes.new('ShaderNodeMath')
gain.operation='MULTIPLY'
gain.inputs[1].default_value=.54
links.new(ray.outputs['Is Camera Ray'],gain.inputs[0])
links.new(gain.outputs[0],surface.inputs['Emission Strength'])
def aim(o,p):
 o.rotation_euler=(Vector(p)-o.location).to_track_quat('-Z','Y').to_euler()
b.ops.object.camera_add(location=(7.85,-15.9,6.15))
cam=b.context.object;s.camera=cam;aim(cam,(.068,-.38,.04));cam.data.lens=76
s.world.color=(.32,.34,.39)
def light(n,p,size,h,power,col):
 b.ops.object.light_add(type='AREA',location=p)
 o=b.context.object;o.name=n;o.data.shape='RECTANGLE';o.data.size=size;o.data.size_y=h;o.data.energy=power;o.data.color=col;aim(o,(0,0,0))
light('Key',(-4,-5,7),5,4,980,(1,.948,.89))
light('Stripbox',(6,-3,4),2,5,650,(.81,.9,1))
light('Rim',(1,4,6),5,3,1150,(1,1,1))
light('Optical catchlight',(-4,-6,1.5),1,3,145,(.8,.92,1))
light('Finder reflection',(-1.65,-6,-.2),.38,1.85,24,(.67,.8,1))
s.render.filepath='first.png'
s.render.image_settings.file_format='PNG'

b.context.preferences.filepaths.save_version=0
b.ops.wm.save_as_mainfile(filepath='first.blend')
b.ops.render.render(write_still=True)
