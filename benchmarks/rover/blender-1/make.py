import bpy as b, math as m
from mathutils import Vector
from math import pi,cos,sin
b.ops.wm.read_factory_settings(use_empty=True)
s=b.context.scene
s.render.engine='CYCLES'
s.cycles.device='CPU'
s.cycles.samples=48
s.cycles.use_denoising=True
s.cycles.max_bounces=5
s.render.resolution_x=s.render.resolution_y=512
s.render.resolution_percentage=100
s.view_settings.view_transform='AgX'
s.view_settings.look='AgX - Medium High Contrast'
def mat(name,c,r=.32,metal=0,glow=0):
 a=b.data.materials.new(name);a.use_nodes=True
 p=a.node_tree.nodes.get('Principled BSDF').inputs
 p['Base Color'].default_value=(*c,1);p['Roughness'].default_value=r;p['Metallic'].default_value=metal
 if glow:
  p['Emission Color'].default_value=(*c,1);p['Emission Strength'].default_value=glow
 return a
iv=mat('Porcelain ivory',(.91,.815,.625),.265)
red=mat('Poppy coral',(.81,.052,.031),.25)
gold=mat('Satin brass',(.82,.425,.117),.26,.78)
black=mat('Graphite rubber',(.034,.042,.054),.49)
trim=mat('Blue gunmetal',(.052,.076,.095),.29,.54)
glass=mat('Midnight visor',(.006,.016,.026),.205,.24)
mint=mat('Seafoam light',(.125,1,.715),.23,.05,2.1)
dark=mat('Recess',(.009,.013,.019),.52)
floor=mat('Warm mist',(.68,.72,.735),.78)
def finish(o,n,a,bev=0,parent=None):
 o.name=n;o.data.name=n;o.data.materials.append(a)
 if parent:o.parent=parent
 for f in o.data.polygons:f.use_smooth=True
 if bev:
  v=o.modifiers.new('Soft edges','BEVEL');v.width=bev;v.segments=5;v.harden_normals=True
  w=o.modifiers.new('Surface normals','WEIGHTED_NORMAL');w.keep_sharp=True
 return o
def box(n,l,d,a,v,p=None):
 b.ops.mesh.primitive_cube_add(size=1,location=l)
 o=b.context.object;o.dimensions=d;b.ops.object.transform_apply(location=False,rotation=False,scale=True)
 return finish(o,n,a,v,p)
def cyl(n,l,r,h,a,v=.02,axis='Z',p=None):
 b.ops.mesh.primitive_cylinder_add(vertices=64,radius=r,depth=h,location=l,rotation=(pi/2 if axis=='Y' else 0,pi/2 if axis=='X' else 0,0))
 return finish(b.context.object,n,a,v,p)
def ball(n,l,r,a,p=None):
 b.ops.mesh.primitive_uv_sphere_add(segments=48,ring_count=32,radius=r,location=l)
 return finish(b.context.object,n,a,0,p)
def mesh(n,verts,faces,a,p=None):
 d=b.data.meshes.new(n);d.from_pydata(verts,[],faces);d.update()
 o=b.data.objects.new(n,d);s.collection.objects.link(o)
 return finish(o,n,a,0,p)
# Rounded panels, lofted from back to front
def panel(n,l,w,h,r,profile,a,p=None):
 vs=[];fs=[];N=52
 for k,(depth,inset) in enumerate(profile):
  for j,(sx,sz) in enumerate([(1,1),(-1,1),(-1,-1),(1,-1)]):
   for i in range(13):
    t=(j+i/12)*pi/2
    vs.append((sx*(w/2-r)+(r-inset)*cos(t),-depth,sz*(h/2-r)+(r-inset)*sin(t)))
  if k:
   for i in range(N):
    u=(k-1)*N+i;v=(k-1)*N+(i+1)%N;fs.append((u,v,v+N,u+N))
 fs.extend([tuple(reversed(range(N))),tuple(range(len(vs)-N,len(vs)))])
 o=mesh(n,vs,fs,a,p);o.location=l
 for f in o.data.polygons[-2:]:f.use_smooth=False
 return o
box('Keel',(0,0,.8),(1.91,2.95,.5),trim,.19)
box('Lower bumper',(0,0,.95),(2.19,3.24,.37),iv,.17)
box('Belt gasket',(0,0,1.084),(2.17,3.23,.102),trim,.049)
box('Monocoque',(0,0,1.355),(2.25,3.35,.57),iv,.226)
for i in range(3):
 for side in [-1,1]:
  for name,x,w,h,a in [('lip',1.121,.148,.343,trim),('slot',1.128,.108,.302,dark)]:
   o=panel('Vent '+name+str(i)+' '+str(side),(x*side,(i-1)*.219,1.357),w,h,w*.49,[(0,0),(.008,.001),(.012,.009)],a)
   o.rotation_euler.z=side*pi/2
for side in [-1,1]:
 for n,y,r,h,a in [('Lamp casing',-1.666,.158,.07,trim),('Lamp rim',-1.705,.131,.046,gold),('Lamp lens',-1.73,.099,.028,iv)]:
  cyl(n+str(side),(.677*side,y,1.355),r,h,a,.012,'Y')
box('Front skid',(0,-1.61,.934),(1.52,.17,.168),trim,.075)
for y in [-1.01,1.01]:
 cyl('Drive shaft',(0,y,.713),.235,2.87,trim,.035,'X')
 for side in [-1,1]:
  n=('Port' if side<0 else 'Starboard')+(' fore' if y<0 else ' aft')
  x=1.465*side;z=.713
  cyl(n+' tire',(x,y,z),.642,.588,black,.108,'X')
  # single tread mesh with individual softened blocks
  verts=[];faces=[]
  for j in range(22):
   t=2*pi*j/22
   for q in [-1,1]:
    base=len(verts)
    for k in range(8):
     ax=.142*q+(.134 if k&1 else -.134)
     tan=(.069 if k&2 else -.069)+.26*abs(ax)
     rad=.708 if k&4 else .595
     verts.append((ax,rad*cos(t)-tan*sin(t),rad*sin(t)+tan*cos(t)))
    for f in [(0,2,3,1),(4,5,7,6),(0,1,5,4),(2,6,7,3),(0,4,6,2),(1,3,7,5)]:
     faces.append(tuple(base+i for i in reversed(f)))
  o=mesh(n+' tread',verts,faces,black);o.location=(x,y,z)
  v=o.modifiers.new('Rounded tread','BEVEL');v.width=.029;v.segments=3
  o.modifiers.new('Normals','WEIGHTED_NORMAL')
  for label,dx,r,h,a,v in [('rim',.286,.445,.058,trim,.025),('hub',.32,.373,.08,gold,.032),('well',.359,.254,.015,trim,.007),('boss',.381,.182,.088,gold,.036),('cap',.425,.081,.021,iv,.01)]:
   cyl(n+' '+label,(x+side*dx,y,z),r,h,a,v,'X')
for label,z,r,h,a in [('Turret',1.649,.59,.135,trim),('Bearing',1.739,.484,.103,gold),('Neck',1.878,.375,.24,trim),('Collar',1.99,.476,.13,red)]:
 cyl(label,(0,-.27,z),r,h,a,.038)
head=b.data.objects.new('Look direction',None);s.collection.objects.link(head);head.location=(0,-.27,2.73);head.rotation_euler.z=.155
panel('Helmet',(0,0,0),2.49,1.56,.49,[(-.716,.31),(-.704,.22),(-.66,.13),(-.58,.054),(-.49,.013),(-.4,0),(.42,0),(.514,.015),(.59,.055),(.65,.125),(.68,.21),(.684,.27)],red,head)
panel('Window seal',(0,0,0),2.17,1.277,.399,[(.635,0),(.681,0),(.703,.012),(.717,.038),(.718,.065)],trim,head)
panel('Inset display',(0,0,0),2.055,1.165,.349,[(.709,0),(.722,.012),(.737,.067),(.747,.16),(.751,.29)],glass,head)
for q in [-1,1]:
 panel('Eye '+str(q),(.439*q,-.744,.016),.246,.473,.122,[(0,0),(.014,.003),(.025,.016),(.03,.046)],mint,head)
 cyl('Pivot '+str(q),(1.236*q,.023,0),.242,.09,red,.036,'X',head)
 cyl('Pivot trim '+str(q),(1.286*q,.023,0),.158,.042,gold,.018,'X',head)
cyl('Aerial base',(.756,.165,.79),.148,.14,trim,.036,'Z',head)
cyl('Ferrule',(.756,.165,.869),.095,.092,gold,.02,'Z',head)
cyl('Whip',(.756,.165,1.178),.035,.625,gold,.009,'Z',head)
ball('Beacon',(.756,.165,1.52),.159,red,head)
parts=list(s.objects)
curve=[(-35,0),(4,0)]+[(4+5*sin(i*pi/64),5-5*cos(i*pi/64)) for i in range(1,33)]+[(9,30)]
back=mesh('Seamless studio sweep',[(x,y,z) for y,z in curve for x in (-40,40)],[(i,i+1,i+3,i+2) for i in range(0,2*len(curve)-2,2)],floor)
back.rotation_euler.z=.611
s.world=b.data.worlds.new('Studio');s.world.use_nodes=True
s.world.node_tree.nodes['Background'].inputs[0].default_value=(.56,.615,.72,1)
def aim(o,target):o.rotation_euler=(Vector(target)-o.location).to_track_quat('-Z','Y').to_euler()
def light(n,l,power,size,color):
 b.ops.object.light_add(type='AREA',location=l);o=b.context.object;o.name=n;o.data.energy=power;o.data.shape='DISK';o.data.size=size;o.data.color=color;aim(o,(0,0,1.5))
light('Key',(-4,-5,7),820,4.5,(1,.88,.76))
light('Softbox',(5,-2,5),490,3.5,(.83,.92,1))
light('Edge',(1,4,6),920,3,(1,.87,.69))
b.ops.object.camera_add(location=(6.55,-9.35,4.36));s.camera=b.context.object;s.camera.data.lens=63
aim(s.camera,(0,0,1.94))
s.render.filepath=b.path.abspath('//first.png')
b.context.preferences.filepaths.save_version=0
b.ops.wm.save_as_mainfile(filepath=b.path.abspath('//first.blend'))
b.ops.render.render(write_still=True)
b.ops.object.select_all(action='DESELECT')
for o in parts:o.select_set(True)
b.ops.export_scene.gltf(filepath=b.path.abspath('//first.glb'),use_selection=True,export_apply=True)
