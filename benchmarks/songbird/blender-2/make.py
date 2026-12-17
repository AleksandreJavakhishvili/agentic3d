import bpy as b, math as m, os
from mathutils import Vector as V
from math import sin,cos,pi
b.ops.object.select_all(action='SELECT')
b.ops.object.delete(use_global=False)
s=b.context.scene
def mat(name,c,metal=0,r=.28,coat=.24):
 a=b.data.materials.new(name); a.use_nodes=True
 p=a.node_tree.nodes['Principled BSDF']
 for k,v in [('Base Color',(*c,1)),('Metallic',metal),('Roughness',r),('Coat Weight',coat),('Coat Roughness',.16)]:p.inputs[k].default_value=v
 return a
teal=mat('Lagoon | kiln enamel',(.006,.199,.205),.18,.24,.4)
mint=mat('Sea glass',(.025,.42,.39),.17)
deep=mat('Petrol',(.005,.088,.115),.24)
cream=mat('Vanilla porcelain',(.97,.786,.49))
gold=mat('Warm polished brass',(.88,.49,.135),.88,.225)
bronze=mat('Antique brass',(.39,.163,.035),.83)
orange=mat('Tangerine',(.99,.19,.015))
amber=mat('Burnt orange',(.79,.083,.008))
black=mat('Obsidian',(.003,.007,.014),.15,.125)
white=mat('Glint',(1,1,1))
floor=mat('Warm stone',(.75,.733,.675),0,.8,0)
def finish(o,n,a):
 o.name=n;o.data.name=n;o.data.materials.append(a)
 for p in o.data.polygons:p.use_smooth=True
 return o
def ball(n,a,loc,scale,axis=None):
 b.ops.mesh.primitive_uv_sphere_add(segments=48,ring_count=32,location=loc)
 o=finish(b.context.object,n,a);o.scale=scale
 if axis:o.rotation_euler=V(axis).to_track_quat('Z','Y').to_euler()
 return o
def rod(n,a,x,y,r):
 x,y=V(x),V(y);d=y-x
 b.ops.mesh.primitive_cylinder_add(vertices=64,radius=r,depth=d.length,location=(x+y)/2)
 o=finish(b.context.object,n,a);o.rotation_euler=d.to_track_quat('Z','Y').to_euler()
 mod=o.modifiers.new('Rolled edges','BEVEL');mod.width=min(.026,d.length*.23);mod.segments=4
 o.modifiers.new('Normals','WEIGHTED_NORMAL')
def mesh(n,a,v,f,sub=2):
 d=b.data.meshes.new(n);d.from_pydata(v,[],f);o=b.data.objects.new(n,d);s.collection.objects.link(o);finish(o,n,a)
 if sub:
  q=o.modifiers.new('Silken contours','SUBSURF');q.levels=q.render_levels=sub
 return o
# height, center, longitudinal radius, transverse radius, bib angle
rows=[(.58,0,.001,.001,2.4),(.58,0,.54,.49,2.34),(.71,.02,.98,.78,2.02),(1.01,.04,1.37,.99,1.72),(1.46,0,1.61,1.115,1.35),(1.86,-.04,1.66,1.1,1.06),(2.12,-.12,1.57,1.02,.94),(2.33,-.32,1.4,.96,.77),(2.53,-.61,1.13,.925,.51),(2.59,-.68,1.062,.91,.16),(2.6,-.69,1.05,.905,.001),(2.9,-.77,.94,.84,.001),(3.23,-.81,.747,.676,.001),(3.46,-.81,.41,.377,.001),(3.53,-.81,.001,.001,.001)]
# Sample the cubic shell before spacing the vertices along the bib edge.
rows.pop(9)
rows=[rows[0]]*2+rows+[rows[-1]]*2
profile=[]
for j in range(len(rows)-3):
 for step in range(12):
  t=step/12
  weights=[(1-t)**3,4-6*t*t+3*t**3,1+3*t+3*t*t-3*t**3,t**3]
  profile.append([sum(w*r[k] for w,r in zip(weights,rows[j:j+4]))/6 for k in range(5)])
v=[];f=[];N=192
for j,(z,x,l,w,t) in enumerate(profile):
 for i in range(N):
  u=(i-48)*t/48 if i<96 else t+(i-96)*(2*pi-2*t)/96
  v.append((x-l*cos(u),w*sin(u),z))
  k=j*N+i;h=j*N+(i+1)%N
  if j:f.append((k-N,k,h,h-N))
f.extend([tuple(range(N)),tuple(reversed(range(len(v)-N,len(v))))])
o=mesh('01 • Enamel shell and breast',teal,v,f,0);o.data.materials.append(cream)
for p in o.data.polygons:
 p.material_index=int(p.index%N<96 and p.index//N<len(profile)-1 and profile[p.index//N][4]>.002)
o.data.polygons[-2].material_index=1
def plume(n,a,start,end,width,depth,side):
 A=V(start);D=V(end)-A;U=D.normalized();B=U.cross(V(side)).normalized();C=U.cross(B);v=[];f=[]
 for j in range(25):
  t=(1-cos(j*pi/24))/2;R=max(.0001,sin(j*pi/24))*(1.38-.9*t)
  if n.startswith("Tail"):R=max(.0001,sin(j*pi/24))**.83*(1.06-.17*t)
  elif "flight" in n:R=max(.0001,sin(j*pi/24))**.86*(1.15-.31*t)
  for i in range(32):
   u=2*pi*i/32;v.append(A+t*D+R*(B*width*cos(u)+C*depth*sin(u)))
   k=j*32+i;h=j*32+(i+1)%32
   if j:f.append((k-32,h-32,h,k))
 f.extend([tuple(reversed(range(32))),tuple(range(len(v)-32,len(v)))])
 mesh(n,a,v,f,1)
for sign,label in [(-1,'Port'),(1,'Starboard')]:
 def pt(x,y,z):return (x,y*sign,z)
 normal=V((-.49,.868*sign,.08));P=V(pt(-1.24,.68,2.81))
 for name,a,d,r,h in [('Socket',deep,-.037,.266,.093),('Eye bezel',gold,.021,.232,.067),('Glass eye',black,.062,.202,.118)]:
  ball(label+' '+name,a,P+d*normal,(r,r,h),normal)
 ball(label+' catchlight',white,P+.163*normal+V(pt(-.045,-.025,.061)),(.039,)*3)
 side=(0,sign,0)
 plume(label+' wing border',deep,pt(-.794,1,1.7),pt(1.44,.78,1.88),.64,.215,side)
 for i,a in enumerate([deep,teal,mint]):
  plume(label+' flight '+str(i),a,pt(-.38,1.108,1.55+i*.115),pt(1.18+i*.14,.93,1.24+i*.382),.231,.155,side)
 plume(label+' wing mantle',teal,pt(-.84,1.01,1.74),pt(.87,1.17,1.76),.568,.25,side)
 for i in range(3):
  ball(label+' gold fleck '+str(i),gold,pt(-.49+i*.135,1.278+i*.020,1.77-.095*(i%2)),(.044,.026,.044))
 ankle=V(pt(-.18,.515,.165))
 rod(label+' leg',gold,ankle,pt(.02,.515,.86),.092)
 rod(label+' cuff',bronze,pt(-.09,.515,.48),pt(-.046,.515,.633),.141)
 ball(label+' foot',gold,ankle,(.268,.183,.139))
 for i in [-1,0,1]:
  D=V((-.63+.14*abs(i),.24*i,0))
  ball(label+' toe '+str(i),gold,ankle+D*.53+V((0,0,-.056)),(.106,.109,D.length*.66),D)
 ball(label+' heel',gold,pt(.053,.515,.112),(.33,.102,.11))
for i,a in enumerate([deep,teal,mint]):
 plume('Tail '+str(i),a,(.88,(i-1)*.23,1.72),(2.73-.12*i,(i-1)*.57,2.44+.26*i),.337,.142,(0,0,1))
for n,a,z,h,tip in [('lower',amber,2.38,.128,2.19),('upper',orange,2.48,.2,2.24)]:
 plume('Bill '+n,a,(-1.51,0,z),(-tip,0,2.405),.31,h,(0,0,1))
A=V((.4,-1.19,1.64));D=V((.22,-.9755,0));B=V((.9755,.22,0));Z=V((0,0,1))
for n,a,l,h,r in [('Escutcheon',bronze,-.09,.149,.283),('Gilt rim',gold,.14,.216,.243),('Recess',deep,.21,.23,.17),('Barrel',gold,.225,.41,.131),('Spindle',gold,.36,1.70,.081),('Collar',bronze,1.44,1.55,.112),('Boss',gold,1.53,1.73,.144)]:
 rod(n,a,A+l*D,A+h*D,r)
for i in [-1,1]:
 b.ops.mesh.primitive_torus_add(major_segments=72,minor_segments=24,major_radius=.378,minor_radius=.088,location=A+1.665*D+i*.389*Z)
 o=finish(b.context.object,'Key bow '+str(i),gold);o.rotation_euler=D.to_track_quat('Z','Y').to_euler()
b.ops.mesh.primitive_plane_add(size=200)
ground=finish(b.context.object,'Plinth',floor)
def point(o,t):o.rotation_euler=(V(t)-o.location).to_track_quat('-Z','Y').to_euler()
b.ops.object.camera_add(location=(-5.8,-11.8,5.95));cam=b.context.object;s.camera=cam;cam.data.type='ORTHO';cam.data.ortho_scale=5.82;point(cam,(.22,0,1.72))
def light(n,p,e,w,h):
 b.ops.object.light_add(type='AREA',location=p);o=b.context.object;o.name=n;o.data.energy=e;o.data.shape='RECTANGLE';o.data.size=w;o.data.size_y=h;point(o,(0,0,1.55))
light('Softbox',(-4,-4,7),615,4,4)
light('Strip',(3,2,6),745,3,4)
light('Card',(3,-5,3),190,2,4)
s.world.use_nodes=True;s.world.node_tree.nodes['Background'].inputs[0].default_value=(.34,.38,.45,1)
s.render.engine='CYCLES';s.cycles.device='CPU';s.cycles.samples=48;s.cycles.use_denoising=True
s.render.resolution_x=s.render.resolution_y=512;s.render.resolution_percentage=100
s.view_settings.look='AgX - Medium High Contrast'
path=os.path.abspath('first')
s.render.filepath=path+'.png';b.context.preferences.filepaths.save_version=0
b.ops.wm.save_as_mainfile(filepath=path+'.blend')
b.ops.render.render(write_still=True)
b.ops.object.select_all(action='DESELECT')
for o in s.objects:o.select_set(o.type=='MESH' and o!=ground)
b.ops.export_scene.gltf(filepath=path+'.glb',use_selection=True,export_apply=True)
