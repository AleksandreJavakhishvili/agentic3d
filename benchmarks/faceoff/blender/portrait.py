"""RINGSIDE | A procedural double portrait.
Run with Blender 4.5 in background mode from the output directory.
Distances are expressed in centimetres. All meshes, fibres, shaders,
light sources and the arena are constructed in this file.
"""
import bpy as b, math,random,sys,os
from math import *
from mathutils.kdtree import KDTree
from mathutils.bvhtree import BVHTree
from mathutils import Vector as V, Matrix as M
r=random.Random(133)
U=r.uniform
b.ops.wm.read_factory_settings(use_empty=True)
S=b.context.scene
S.render.engine='CYCLES'
S.cycles.samples=7
S.cycles.use_denoising=True
S.cycles.max_bounces=4
S.cycles.diffuse_bounces=2
S.cycles.glossy_bounces=2
S.render.image_settings.file_format='PNG'
S.render.image_settings.color_mode='RGB'
S.render.image_settings.color_depth='16'
S.cycles.sample_clamp_indirect=6
S.render.resolution_x=1280; S.render.resolution_y=800
S.render.resolution_percentage=100
S.view_settings.view_transform='AgX'
S.view_settings.look='AgX - Medium High Contrast'
S.world=b.data.worlds.new('Night');S.world.color=(.005,.008,.016)
S.unit_settings.scale_length=.01
def mat(name,c,rough=.4,grain=0,shine=0,sub=0):
 m=b.data.materials.new(name); m.diffuse_color=(*c,1);m.use_nodes=True
 n=m.node_tree.nodes; link=m.node_tree.links.new;p=n.get('Principled BSDF')
 def setp(k,v):p.inputs[k].default_value=v
 setp('Base Color',(*c,1));setp('Roughness',rough);setp('Coat Weight',shine);setp('Coat Roughness',.2)
 if sub:setp('Subsurface Weight',sub);setp('Subsurface Scale',.18)
 if grain:
  tex=n.new('ShaderNodeTexCoord')
  def noise(freq):
   a=n.new('ShaderNodeTexNoise');a.inputs['Scale'].default_value=freq;a.inputs['Detail'].default_value=3;link(tex.outputs['Object'],a.inputs[0]);return a
  a=noise(grain);q=n.new('ShaderNodeBump');q.inputs['Strength'].default_value=.46;q.inputs['Distance'].default_value=.043 if sub else .032
  link(a.outputs[0],q.inputs['Height']);link(q.outputs[0],p.inputs['Normal'])
  d=noise(.94);t=n.new('ShaderNodeValToRGB')
  for el,f in zip(t.color_ramp.elements,[.73,1.24]):el.color=(*(x*f for x in c),1)
  link(d.outputs[0],t.inputs[0]);link(t.outputs[0],p.inputs[0])
  if sub:
   speck=noise(2.36);v=n.new('ShaderNodeValToRGB')
   for el,f in zip(v.color_ramp.elements,[.206,.646]):el.color=(f,f,f,1)
   link(speck.outputs[0],v.inputs[0]);link(v.outputs[0],p.inputs['Roughness'])
   # broader variations in sebum, surface texture and capillary colour
   oily=noise(.32)
   ramp=n.new('ShaderNodeValToRGB')
   for e,shade in zip(ramp.color_ramp.elements,[(.66,.37,.32,1),(1,.97,.85,1)]):
    e.color=shade
   link(oily.outputs[0],ramp.inputs[0])
   mod=n.new('ShaderNodeMixRGB');mod.blend_type='MULTIPLY';mod.inputs[0].default_value=.55
   link(t.outputs[0],mod.inputs[1]);link(ramp.outputs[0],mod.inputs[2]);link(mod.outputs[0],p.inputs[0])
   mid=noise(2.07);bump=n.new('ShaderNodeBump')
   bump.inputs['Strength'].default_value=.28;bump.inputs['Distance'].default_value=.048
   link(mid.outputs[0],bump.inputs['Height']);link(q.outputs[0],bump.inputs['Normal']);link(bump.outputs[0],p.inputs['Normal'])
 return m
def glow(c,power):
 m=mat('Arena lamp',c);a=m.node_tree.nodes.get('Principled BSDF');a.inputs['Emission Color'].default_value=(*c,1);a.inputs['Emission Strength'].default_value=power;return m
black=mat('Shadow',(.005,.002,.003),.6)
white=mat('Cotton',(.71,.67,.57),.66,13)
thread=mat('Thread',(.35,.31,.25),.65)
eye=mat('Sclera',(.48,.367,.302),.23,0,.38)
sweat=mat('Sweat',(.83,.79,.72),.095,0,.34)
sweat.node_tree.nodes['Principled BSDF'].inputs['Transmission Weight'].default_value=.96
hot=glow((1,.89,.74),3)
I=M.Identity(4);T=I
def group(name):
 global collection
 collection=b.data.collections.new(name)
 S.collection.children.link(collection)
def tr(x,y,z):return M.Translation((x,y,z))
def rot(axis,d):return M.Rotation(radians(d),4,axis)
def mesh(name,v,f,m,sub=0):
 a=b.data.meshes.new(name);a.from_pydata(v,[],f);a.update();o=b.data.objects.new(name,a);collection.objects.link(o);o.matrix_world=T
 a.materials.append(m)
 for p in a.polygons:p.use_smooth=True
 if sub:
  md=o.modifiers.new('Tailored','SUBSURF');md.levels=sub;md.render_levels=sub
 return o
def grid(name,rows,m,closed=False,caps=False,sub=0,flip=False):
 w=len(rows[0]);h=len(rows);f=[]
 for j in range(h-1):
  for i in range(w if closed else w-1):
   a=j*w+i;d=j*w+(i+1)%w;f.append((a,d,d+w,a+w))
 if caps:f.extend([tuple(reversed(range(w))),tuple(range((h-1)*w,h*w))])
 return mesh(name,sum(rows,[]),[q[::-1] for q in f] if flip else f,m,sub)
def angles(n):return [2*pi*i/n for i in range(n)]
def seq(n):return [i/n for i in range(n+1)]
def ball(c,s,m,axis=None,n=24,name='Form'):
 a=V((0,0,1)).rotation_difference(V(axis).normalized()).to_matrix() if axis!=None else M.Identity(3)
 return grid(name,[[V(c)+a@V((s[0]*sin(t)*cos(p),-s[1]*cos(t)*cos(p),s[2]*sin(p))) for t in angles(n)] for p in [3.139*(i-.5) for i in seq(n//2)]],m,True,True)
def length(a,d,x,y,m,extra=0):
 a,d=V(a),V(d);return ball((a+d)*.5,(x,y,(d-a).length*.5+extra),m,d-a)
def tube(points,rad,m,sub=1,n=8,name='Contour'):
 pts=list(map(V,points));rows=[];u=None
 for i,c in enumerate(pts):
  z=(pts[min(i+1,len(pts)-1)]-pts[max(0,i-1)]).normalized()
  if u==None:u=z.orthogonal()
  v=z.cross(u).normalized();u=v.cross(z)
  rr=rad[i] if isinstance(rad,list) else rad
  rows.append([c+rr*(cos(t)*u+sin(t)*v) for t in angles(n)])
 return grid(name,rows,m,True,True,sub)
def sample(keys,z):
 j=next((i for i in range(len(keys)-1) if keys[i+1][0]>=z),len(keys)-2)
 a,d=keys[j:j+2];p=keys[max(0,j-1)];q=keys[min(len(keys)-1,j+2)];h=d[0]-a[0];t=max(0,min(1,(z-a[0])/h))
 return [x+(y-x)*t*t*(3-2*t)+h*t*(1-t)*((1-t)*(y-bb)/(d[0]-p[0])-t*(aa-x)/(q[0]-a[0])) for x,y,bb,aa in zip(a[1:],d[1:],p[1:],q[1:])]
def loft(keys,m,n=40,sub=1,name='Form'):
 return grid(name,[[(x+w*sin(t),y-d*cos(t),z) for t in angles(n)] for z,w,d,x,y in keys],m,True,True,sub)
def fuse(obs,res,steps,name):
 b.ops.object.select_all(action='DESELECT')
 for o in obs:o.select_set(True)
 o=obs[0];b.context.view_layer.objects.active=o;b.ops.object.join();o.name=name
 o.data.remesh_voxel_size=res;b.ops.object.voxel_remesh()
 md=o.modifiers.new('Blend','SMOOTH');md.factor=.86;md.iterations=steps;b.ops.object.modifier_apply(modifier=md.name)
 for p in o.data.polygons:p.use_smooth=True
 return o
def G(x):return exp(-x*x)
class Strands:
 def __init__(self,m,name):
  self.m=m;self.name=name;self.v=[];self.f=[]
 def add(self,path,radii,n=4):
  start=len(self.v);u=None
  for i,c in enumerate(path):
   z=(path[min(i+1,len(path)-1)]-path[max(0,i-1)]).normalized()
   if u==None:u=z.orthogonal()
   v=z.cross(u).normalized();u=v.cross(z)
   base=len(self.v)
   self.v.extend([c+radii[i]*(u*cos(t)+v*sin(t)) for t in angles(n)])
   if i:
    self.f.extend([(base-n+j,base-n+(j+1)%n,base+(j+1)%n,base+j) for j in range(n)])
 def finish(self):
  if self.v:mesh(self.name,self.v,self.f,self.m)
def tree(obj):
 return BVHTree.FromPolygons([v.co for v in obj.data.vertices],[tuple(p.vertices) for p in obj.data.polygons])
def face(k):
 global T
 head=T
 keys=[(0,1.1,8.4,6),(0.5,3,9,3),(1.7,4.55,9.45,-.6),(3.6,6.35,9,-4),(5.5,6.95,9.15,-6),(7.6,7.35,8.55,-8),(10,7.78,8.15,-9.25),(12,7.53,7.93,-10),(14,7.63,8.76,-10.2),(17,7.92,8.45,-10),(20,7.52,7.62,-9),(22.5,6,5.85,-7),(24,3.65,3.1,-4.7),(24.8,.2,-.5,-1)]
 def surface(t,z):
  w,a,d=sample(keys,z);x=w*sin(t)*(1+.066*(1-k)*G((z-4)/3)+.039*k*G((z-10)/2));h=cos(t);f=(a+d)/2+(a-d)/2*h
  if h>0:
   X=abs(x)
   f+=h*(.99*G((X-4.45)/2.25)*G((z-9.55)/1.72)-.63*G((X-3.4)/2.1)*G((z-11.67)/1.15)+1.04*G((X-3.21)/2.86)*G((z-12.89-.15*X)/.86)+.36*G((X-2)/1.5)*G((z-5.55)/1.73)-.34*G((X-2.52)/.48)*G((z-5)/.77)-.33*G((z-3.34)/.45)*G(x/2.3))
   f+=h*(.53*G((X-5.37)/1.78)*G((z-10.21)/1.14)+.27*G((X-1.12)/.57)*G((z-13.64)/1.39))
   f-=h*(.31*G((X-5.13)/1.25)*G((z-6.84)/2.04)+.151*G((X-2.25-.51*(7.1-z))/.273)*G((z-6.24)/1.46))
   f+=h*(.26*G((X-3.23-.31*(6.73-z))/.56)*G((z-6.47)/1.23)-.17*G((X-.47)/.17)*G((z-13.82)/.98))
   f+=.043*sin(9.6*z+.61*sin(x*1.48))*G((z-15.44)/.77)*G(x/3)
   f+=.12*G((x+3.46)/1.68)*G((z-9.83)/.69)
  return V((x,-f,z))
 def F(x,z):
  return -surface(asin(max(-.999,min(.999,x/(sample(keys,z)[0]*(1+.066*(1-k)*G((z-4)/3)+.039*k*G((z-10)/2)))))),z).y
 obs=[grid('Head',[[surface(t,24.8*i) for t in angles(144)] for i in seq(160)],skin,True,True)]
 obs.append(loft([(6.75,.35,.48,0,-9),(7.15,.74,1.08,0,-9.55),(7.65,1.22,1.47,0,-9.86),(8.2,1.24-.29*k,1.78,0,-9.73-.41*k),(9,.98,1.59,0,-9.14-.34*k),(10.13,.89,1.38,0,-8.84-.44*k),(11.54,.89,1.34,0,-8.23-.26*k),(12.5,1.15,1.16,0,-8.08),(14.4,1.43,.95,0,-8.18)],skin,sub=0))
 for s in [-1,1]:
  obs.append(ball((s*(1.32-.24*k),-9.12,7.68),(.917-.15*k,1.14,.743),skin))
  obs.append(length((s*.44,-9.03,5.58),(s*.38,-9.22,7.34),.21,.26,skin))
  obs.append(ball((s*7.65,.22,9.42),(1.17,1.68,3.05),skin,(s*.21,.12,1)))

 obs.append(ball((0,-10.47-.46*k,8.01),(.94-.11*k,1.13,.916),skin))
 obs.append(ball((0,-8.64,1.83),(2.81,1.11,1.37),skin))
 sculpture=fuse(obs,.087,21,'Portrait sculpt')
 bvh=tree(sculpture)
 def contact(x,z):
  v=bvh.ray_cast(V((x,-22,z)),V((0,1,0)))[0]
  return -v.y if v!=None else F(x,z)
 fine=Strands(hair,'Brow hairs')
 crease=mat('Warm creases',[(.125,.03,.021),(.309,.103,.071)][k],.48)

 for s in (-1,1):
  ball((s*(1.16-.22*k),-10.02,7.28),(.486,.23,.208),dark,(s*.29,-.42,1))
  # pinna
  T=head@tr(s*7.77,-.07,9.42)@rot('Z',s*77)@rot('X',-10)@rot('Y',s*9)
  ball((0,0,0),(1.54,.86,2.86),skin)
  ball((0,-.747,.16),(1.091,.174,1.866),crease)
  tube([(s*1.27*cos(t),-.64-.102*cos(t),.38+2.17*sin(t)) for t in [-1.45+i*5.32 for i in seq(26)]],[.11+.18*sin(pi*t)**.5 for t in seq(26)],skin)
  tube([(s*x,-.914,z) for x,z in [(0,-1.86),(.69,-.61),(.65,.54),(-.22,1.29),(-.76,1.4)]],[.06,.29,.24,.17,.056],skin)
  ball((s*-.41,-.93,-.43),(.36,.14,.63),dark)
  ball((s*-.79,-.91,-.52),(.31,.29,.48),skin)
  tube([(s*x,-.92,z) for x,z in [(.36,.51),(.19,1.17),(.41,1.7)]],[.147,.16,.052],skin)
  T=head
  # lids
  def ep(t):
   x=1.64+3.37*t;z=11.54+.19*t-.08*sin(pi*t)
   f=F(x,z)+.069+.867*sin(pi*t)**.93
   return x,z,f
  def E(t,a):
   x,z,f=ep(t);return (s*x,-f+.28*(a-.5)**2*4*sin(pi*t),z+(.623*a-.369*(1-a))*sin(pi*t)**.79)
  grid('Cornea',[[E(t,a) for t in seq(40)] for a in seq(10)],eye,flip=s<0)
  for upper in [0,1]:
   rows=[]
   for a in seq(10):
    row=[]
    for t in seq(40):
     x,y,z=E(t,upper);h=sin(pi*t)**.55
     z+=(1 if upper else -1)*(.32+1.45*h)*a
     f=(-y)*(1-a)+(contact(x,z)-.13)*a+(.452 if upper else .291)*sin(pi*a)*h
     row.append((x,-f,z))
    rows.append(row)
   grid('Eyelid',rows,skin,flip=(s<0)==bool(upper))
   tube([E(t,upper) for t in seq(24)],[.014+.059*sin(pi*t) for t in seq(24)],hair if upper else lip)
   tube([V(p)+V((0,-.018,0)) for p in rows[5 if upper else 8]],[.008+(.039 if upper else .016)*sin(pi*t) for t in seq(40)],crease)
   if upper:
    for j in range(50):
     t=U(.18,1);p=V(E(t,1))
     fine.add([p,p+V((s*.05,-.13,-.052)),p+V((s*.14,-U(.17,.28),U(-.04,.104)))],[.023,.016,.003])
  ti=.487-.023*k if s==-1 else .52
  for radius,m,offset in [(.758,black,.035),(.683,iris,.05),(.376,black,.075)]:
   rows=[]
   for a in seq(16):
    row=[]
    for t in seq(20):
     u=(2*t-1)*radius*.94;v=(2*a-1)*sqrt(max(0,radius**2-(u/.94)**2))
     tt=ti+u/3.37;x,z,f=ep(tt);v=max(-.364*sin(pi*tt)**.79,min(.621*sin(pi*tt)**.79,v+.187-.038*k))
     row.append((s*x,-f-offset+.28*((v-.127)/.50)**2,z+v))
    rows.append(row)
   grid('Iris',rows,m,flip=s<0)
  x,z,f=ep(ti);ball((s*x-.13,-f-.094,z+.32),(.097,.058,.097),hot,n=12)
  def brow(t):
   x=.93+5.03*t;z=12.64+.59*sin(t*2.85)+.31*t-.11*cos(t*6)+.077*k
   return V((s*x,-contact(s*x,z)-.035,z))
  roots=[brow(t) for t in seq(44)]
  for i in range(450):
   t=U(0,.986);p=brow(t);p.z+=U(-.415,.48)*(1-t)**.59;p.y=-contact(p.x,p.z)
   q=p+V((s*U(.21,.56),0,U(.06,.39)-.61*t*t));q.y=-contact(q.x,q.z)-.06
   fine.add([p,(p+q)*.5+V((0,-U(.074,.18),0)),q],[.034,.039,.008])
  for xoff in [.54,.88]:
   path=[]
   for t in seq(12):
    z=12.97+t*(1.54 if xoff<.6 else .96);x=s*(xoff+.23*t*t)
    path.append((x,-contact(x,z),z))
   tube(path,[.008+.023*sin(pi*t) for t in seq(12)],crease)
  # canthal and nasolabial folds
  for j in range(3):
   path=[]
   for t in seq(16):
    x=s*(4.97+t*(1.02+.14*j));z=11.54-.11*j+(.23-.28*j)*t
    path.append((x,-contact(x,z),z))
   tube(path,[.005+.021*sin(pi*t) for t in seq(16)],crease,1,6)
  for j in range(2):
   path=[]
   for t in seq(17):
    x=s*(1.94+t*1.25+.19*sin(pi*t)+.047*j);z=7.31-2.96*t
    path.append((x,-contact(x,z),z))
   tube(path,[.005+.03*sin(pi*t) for t in seq(17)],crease if not j else skin,1,6)
 fine.finish()
 # lips
 for upper in [0,1]:
  rows=[]
  for a in seq(12):
   row=[]
   for i in seq(60):
    t=i*2-1;x=t*(3.22-.19*k);h=1-t*t
    z=4.85-.229*t*t-.064*cos(t*7)+.059*G(t/.15)+.061*t
    z+=((.78+.24*G((abs(t)-.29)/.19)-.19*G(t/.16)) if upper else -.91)*h**.81*a*(1-.21*k)+(.04 if upper else -.04)*h
    f=contact(x,z)+h*((.72-.277*k)*(1-a)+(.34 if upper else .41)*sin(pi*a))-.056*a+.019*sin(t*54+2*a)*sin(pi*a)
    row.append((x,-f,z))
   rows.append(row)
  grid('Vermilion',rows,lip,flip=not upper)
 tube([(p[0],p[1]+.03,p[2]+.04) for p in rows[0]],[.013+.09*sin(pi*t) for t in seq(60)],dark)
 # beard and shadow
 beard=Strands(hair,'Whiskers')
 for i in range(30200 if k else 13600):
  t=U(-1.43,1.42);z=U(.16,11.75)
  x=surface(t,z).x;ax=abs(x)
  limit=2.48+.37*ax+2.97*(ax/7)**3+.8*G((ax-3)/1.1)+U(-.38,.38)
  mustache=5.75-.097*ax<z<6.61-.10*ax and ax<3.3 and ax>U(.08,.55)
  if z>limit and not mustache and not (abs(t)>1.16 and z<11.5):continue
  if ax<2.98 and 3.67+.24*ax<z<5.81-.233*ax:continue
  if not k and ax>2.7 and abs(t)<1.21 and r.random()<.65:continue
  a=V((sin(t),-cos(t),0));v=bvh.ray_cast(V((0,0,z))+a*18,-a)[0]
  if v==None:continue
  size=U(.092,.37)*(.72+.59*k)
  end=v+a*size*.51+V((copysign(U(0,.21),x),0,-size))
  beard.add([v-a*.034,(v+end)*.5+a*.062,end],[.019,.023,.003])
 beard.finish()
 def hairline(t):
  h=cos(t)
  return 12.97+5.96*max(0,h)**1.52+1.35*G((abs(t)-1.64)/.26)-1.33*G((abs(t)-1.07)/.108)-1.44*min(0,-h)**2+.81*G((abs(t)-.63)/.27)+.92*k
 def scalp(t,u):
  lo=hairline(t)
  z=lo+(24.78-lo)*u
  return surface(t,z)+V((sin(t),-cos(t),1.6*u))*(.038+u*.48)
 fuzz=Strands(hair,'Taper')
 for i in range(10700):
  t=U(-pi,.94);u=U(-.031,.56)
  p=scalp(t,u);th=U(.012,.061)*min(1,max(.16,(u+.035)*5))
  fuzz.add([p,p+V((sin(t)*.079,-cos(t)*.079,.14)),scalp(t+.014,u+.035)],[th,th,.01])
 fuzz.finish()
 def top(t,u):
  return scalp(t,(.096+(.21+.168*k)*(1-max(cos(t),0)**3))*(1-u)+u)
 grid('Fade',[[top(t,u) for t in angles(100)] for u in seq(40)],hair,True,True)
 locks=Strands(hair,'Texture')
 if not k:
  for i in range(5700):
   t=U(-pi,pi);u=U(0,1);p=top(t,u)
   d=(.09+.309*u**.45)*U(.57,1.36)
   a=V((cos(t),sin(t),0));v=V((-sin(t)*u,cos(t)*u,1-u)).normalized()
   path=[p+d*(a*cos(10*h)+v*sin(10*h)+V((sin(t),-cos(t),u))*h) for h in seq(9)]
   locks.add(path,[d*U(.25,.54) for j in path],5)
 else:
  for j in range(94):
   t=-2.76+j*.044
   phase=U(0,6)
   h=U(.53,1.39)+1.41*max(cos(t),0)
   for l in range(24):
    a=t+U(-.055,.055);u=U(-.061,.061);amp=h*U(.85,1.15)
    path=[]
    for f in seq(16):
     g=a-.33*sin(f*pi)+.052*sin(phase+f*9)
     p=top(g,u*(1-f)+f)
     p+=V((-.21*sin(f*pi),-cos(a)*.38+1.53*f,1.12))*amp*(sin(pi*f)**.76)
     path.append(p)
    w=U(.023,.086)
    locks.add(path,[w*(.31+.69*sin(pi*f)**.4) for f in seq(16)],6)
 locks.finish()
 for i in range(447):
  t=U(-1.45,.41);z=U(3,18.4)
  if 10<z<14 or (abs(t)<.42 and z<10):continue
  d=.019+r.random()**4*.098
  a=V((sin(t),-cos(t),0));v=bvh.ray_cast(V((0,0,z))+a*18,-a)[0]
  if v!=None:ball(v-a*d*.12,(d,d,d*U(1,1.55)),sweat,n=10,name='Perspiration')
def glove(k,near):
 # local X is across knuckles, Y palm, Z up wrist
 global T
 palm=mat('Palm',(.018,.013,.016),.38,6)
 def section(z,w,d,y,expnt=.78):
  def power(a):return copysign(abs(a)**expnt,a)
  return [(w*power(sin(t)),y-d*power(cos(t)),z) for t in angles(64)]
 def band(z,w,d,y,h,m):
  grid('Welting',[section(z+a,w+g,d+g,y) for a,g in [(-h*.5,-.33),(-h*.5,0),(-h*.45,.08),(0,.11),(h*.45,.08),(h*.5,0),(h*.5,-.42)]],m,True,True,1)
 def seam(z,w,d,y,m,rad=.085):
  a=section(z,w,d,y);tube(a+a[:2],rad,m)
 for i in range(7):
  z=-17.28+.91*i
  band(z,5.91-.153*i,5.96-.156*i,0,1.39,white)
  seam(z-.31,6.012-.153*i,6.06-.156*i,0,thread,.039)
 band(-9.26,5.46,5.65,0,8,leather)
 band(-9.42,5.56,5.79,0,5.22,accent)
 for z in [-13.12,-12,-6.85,-5.37]:
  seam(z,5.63,5.89,0,palm,.124)
  seam(z+.26,5.71,5.96,0,accent,.075)
  stitches=Strands(thread,'Lockstitch')
  ring=section(z+.27,5.764,6.021,0)
  for j,p in enumerate(ring):
   a=V(p);d=V(ring[(j+1)%len(ring)])
   stitches.add([a.lerp(d,.08),a.lerp(d,.44)+V((0,0,.014)),a.lerp(d,.8)],[.028,.043,.029],5)
  stitches.finish()
 keys=[(-6.35,4.9,5.15,0),(-5.38,5.31,5.58,-.1),(-4.6,5.74,5.86,-.36),(-3,6.12,5.91,-.6),(0,6.99,6.62,-.43),(3,7.52,7.43,0),(6,7.69,8.14,.26),(8.2,7.45,8.05,.4),(10.6,6.67,7.24,.37),(12,5.3,5.99,.1),(13,3.1,3.73,-.44),(13.34,.54,.92,-.53)]
 rows=[]
 for j in seq(68):
  z=-6.35+19.69*j;w,d,y=sample(keys,z)
  row=[]
  for i,(x,yy,zz) in enumerate(section(z,w,d,y,.78+.19*j**3)):
   t=i*pi/32
   crease=.18*sin(z*5+t*7+sin(t*11))*G((z+4.55)/1.4)+.105*sin(t*24+z*.7)*G((z+3)/2.72)+.069*sin(t*17-z*.26)*G((z-10)/3)
   row.append((x+sin(t)*crease,yy-cos(t)*crease,z))
  rows.append(row)
 grid('Knuckle padding',rows,leather,True,True,1)
 for s in [-1,1]:
  paths=[]
  for h in seq(42):
   z=-5.34+17.52*h;w,d,y=sample(keys,z);a=.55+.31*sin(pi*h)
   paths.append((s*(w*(1-a**(2/.8))**.4),y+d*a,z))
  tube(paths,.129,palm)
  tube([(x+s*.098,y-.32,z) for x,y,z in paths],.047,thread)
 # Side gusset joins the striking surface with a double seam
 if near:
  line=[]
  for t in seq(52):
   z=-5.19+t*16.3;w,d,y=sample(keys,z)
   u=-1.63+.225*sin(pi*t)+.38*t**3
   a=.78+.19*((z+6.35)/19.69)**3
   line.append(V((-(w+.05)*abs(sin(u))**a,y-(d+.05)*copysign(abs(cos(u))**a,cos(u)),z)))
  tube(line,[.095*(1-t**5)+.018 for t in seq(52)],accent)
  hem=Strands(accent,'Seam')
  for j in range(0,50,2):
   hem.add([line[j+i]+V((-.025,-.226,0)) for i in range(3)],[.029,.052,.022])
  hem.finish()
 ball((0,5.63,1.27),(5.6,2.4,4.62),palm)
 ball((0,6.81,4),(6.29,2.2,3.67),leather)
 # thumb
 side=1 if near else -1
 a=V((side*3.89,2.95,-3.5));d=V((side*6.02,6.37,5.62))
 length(a,d,3.15,3.49,leather,1.24)
 tube([(side*x,y,z) for x,y,z in [(4.88,5.2,-3.96),(7.61,5.24,-1.83),(8.42,5.48,1.34),(8.38,6.85,4.96),(6.73,8,6.08),(5.2,8.37,6.18)]],.106,accent)
def detail_torso(obj,frame,k):
 # Lay veins along the surface of the deltoid and biceps.
 # Vertices are displaced in the local normal direction, avoiding seams.
 vtree=tree(obj)
 curves=[
  [(30,-42.1),(34,-44.2),(39,-45.3),(42,-46.3),(45,-46.4),(48,-46.1),(51,-45.2),(54,-45.7),(57,-45.3),(60,-46.1)],
  [(40,-45.55),(42,-47.21),(44,-48.13),(46,-49.58),(48,-49.31),(49,-50.12)],
  [(47,-45.96),(49,-44.4),(50.5,-42.89),(53,-42.72),(55,-40.31)],
  [(30,-44.6),(34,-47.41),(37,-48.37),(39,-50),(41,-50.12),(45,-51.03)],
  [(25,-41.12),(29,-39.82),(32,-40.17),(34,-39.16),(36,-37.28),(39,-36.4)],
  [(28,-42.11),(30,-41.42),(33,-40.14)],
  [(27,-10.9),(30,-11.74),(32,-11.65),(34,-10.72),(36,-10.52),(38,-9.92)]]
 points=[];inv=frame.inverted()
 for j,curve in enumerate(curves):
  for t in seq(176):
   z=curve[0][0]+(curve[-1][0]-curve[0][0])*t
   x=sample(curve,z)[0]+.17*sin(2.12*z+j)+k*.49*sin(z*.43)
   start=inv@V((x,-87,z))
   hit=vtree.ray_cast(start,inv.to_3x3()@V((0,1,0)))[0]
   if hit!=None:points.append((hit,(.175 if not j else .104)*sin(pi*t)**.48))
 kd=KDTree(len(points))
 for i,(a,d) in enumerate(points):kd.insert(a,i)
 kd.balance()
 # Cache normals before the first edit
 edits=[]
 for v in obj.data.vertices:
  pos,i,d=kd.find(v.co)
  if d<1.16:edits.append((v,v.normal.copy()*(points[i][1]*G(d/.334))))
 for v,a in edits:v.co+=a
 obj.data.update()
 # droplets biased towards the side facing camera
 drops=Strands(sweat,'Post-round sheen')
 vtree=tree(obj)
 for i in range(2240):
  x=U(-59,-6);z=U(26,69)
  start=inv@V((x,-87,z))
  hit,n,*_=vtree.ray_cast(start,inv.to_3x3()@V((0,1,0)))
  if hit==None:continue
  if z<41 and r.random()<.63:continue
  c=frame@hit
  d=U(.019,.042)+r.random()**6*.087
  c-=frame.to_3x3()@n*(.21*d)
  h=d*U(1,1.68)
  drops.add([c+V((0,0,h*f)) for f in [-1,-.74,-.28,.18,.71,1]],[d*a for a in [.036,.71,.94,1,.56,.02]],8)
 drops.finish()
def boxer(k):
 global T,skin,hair,iris,lip,dark,leather,accent
 skin=mat('Skin • umber' if not k else 'Skin • bronze',[(.237,.089,.049),(.464,.216,.133)][k],.38,6,.082,.163)
 hair=mat('Coils' if not k else 'Espresso',[(.007,.004,.003),(.019,.009,.006)][k],.59,9,.005)
 iris=mat('Iris',[(.092,.032,.012),(.063,.141,.119)][k],.24,0,.36)
 lip=mat('Lips',[(.198,.059,.046),(.359,.116,.093)][k],.41,7,.12,.09)
 dark=mat('Occlusion',[(.038,.008,.006),(.092,.019,.012)][k],.56)
 leather=mat('Oxblood' if not k else 'Cobalt',[(.472,.009,.014),(.009,.069,.405)][k],.339,4.9,.164)
 accent=mat('Cuff',[(.156,.006,.009),(.006,.019,.125)][k],.35,6,.14)
 base=M.Diagonal((1-2*k,1,1,1))
 body=base@tr(-35,0,0)@rot('Z',36+4*k)
 T=body
 chest=[(-4,15,11,0,0),(14,15.4,11.65,0,0),(24,16.37,12.14,0,0),(34,18.14,12.58,0,0),(43,20.23,13,0,0),(50,22.25,13.21,0,.3),(56,23,11.77,0,.45),(60,20,9.52,0,1),(62,13.5,8.48,0,.4),(65,7.99,7.22,.63,-1.1),(70,7.38,7.06,1.21,-3.51),(74,6.87,7.08,1.84,-5.29),(78,5,5,2,-6.24)]
 obs=[loft(chest,skin,56,0)]
 for s in (-1,1):
  obs.append(length((s*3.51,-.82,64.18),(s*23,1,54.2),4.72,6.71,skin))
  obs.append(length((s*5.75,-5.86,73),(s*1.48,-8.61,58.64),1.59,1.65,skin))
  obs.append(length((s*2,-8.96,57.28),(s*18,-5.24,58.67),1.44,1.68,skin))
  obs.append(ball((s*9.87,-9.42,49.14),(10.56,5.75,8.34),skin,(s*.23,.19,1)))
  obs.append(length((s*3,-12,45.41),(s*19.6,-6.45,50.72),3.8,4.12,skin))
  for j in range(3):
   obs.append(ball((s*4.37,-11.07+j*.44,37.33-j*6.81),(4.84,2.39,5.22),skin,(s*.069,.12,1)))
   obs.append(length((s*10.55,-9.71,31.01+j*4),(s*16,-6.81,36.81+j*4),1.79,1.82,skin))
  obs.append(ball((s*20.57,0,52.7),(8.25,8.96,10.43),skin,(s*.35,-.2,-1)))
 T=base
 arms=[]
 for near in [True,False]:
  s=-1 if near else 1
  sh=body@V((s*21,0,53));sh.x*=1-2*k
  elbow=V((-40.35-1*k,-23,26.71+1.93*k)) if near else V((-10.5,-2.62,25.5+.58*k))
  fist=V((-25.53-3*k,-32.5,52.06-1.99*k)) if near else V((-9.88-1.68*k,-14.22+2.81*k,51.38+4.65*k))
  arm=(fist-elbow).normalized()
  upper=(elbow-sh).normalized()
  obs+=[length(sh,elbow,7.4,7.01,skin,3.71),ball(elbow,(5.44,5.25,5.76),skin),length(sh+V((0,-3.35,-3)),elbow+V((1,-1.44,1.2)),6.02,5.3,skin,.88),length(sh+V((s*2,2,-2)),elbow,6.15,6.27,skin,1.53)]
  pts=[elbow+arm*d for d in [-3,0,4,8,13,19,24,26]]
  obs.append(tube(pts,[3.94,5.13,5.69,5.24,4.62,4.03,4.1,4],skin,0,32))
  obs.append(length(elbow+V((-1,-2,0)),elbow+arm*17+V((-.51,-1.1,0)),4.67,4.47,skin))
  arms.append((near,elbow,fist,arm))
 # put torso first for common space
 torso=fuse(obs,.173,52,'Anatomy')
 detail_torso(torso,base@body,k)
 for near,elbow,fist,arm in arms:
  T=base@tr(*fist)@V((0,0,1)).rotation_difference(arm).to_matrix().to_4x4()@rot('Z',-19 if near else 38)
  glove(k,near)
 T=base@tr(-28+k*.7,-6.84,67.56-k*1.01)@rot('Z',51+4*k)@rot('X',12-k*6)@rot('Y',-3+k*6)@M.Diagonal((1.088,1.08,1.062,1))
 face(k)
 T=body
 loft([(0,17,13,0,0),(16,17,13,0,0),(19,16.7,12.99,0,0),(21,16.4,12.7,0,0)],leather)
 for j in range(8):
  loft([(16+j*.787+a,w,13.97,0,0) for a,w in [(0,17.1),(.36,17.46),(.825,17.11)]],accent)
for k in range(2):
 group(["01   /   Crimson","02   /   Cobalt"][k])
 print('Fighter',k,flush=True);boxer(k)
T=I
group("03   /   Arena")
def light(name,pos,target,c,power,w,h=None):
 a=b.data.lights.new(name,'AREA');a.energy=power;a.color=c;a.shape='RECTANGLE';a.size=w;a.size_y=h or w
 o=b.data.objects.new(name,a);collection.objects.link(o);o.location=pos;o.rotation_euler=(V(target)-V(pos)).to_track_quat('-Z','Y').to_euler()
light('Softbox',(0,-50,125),(0,0,60),(1,.79,.61),116000,35,19)
light('Fill',(0,-106,64),(0,0,60),(.52,.71,1),26800,69)
light('Red corner',(-77,19,87),(-30,0,60),(1,.09,.052),182000,17,49)
light('Blue corner',(73,15,92),(30,0,60),(.095,.39,1),191000,17,49)
light('Crown',(0,39,124),(0,0,72),(.62,.81,1),219000,71,14)
light('Catchlight',(0,-21,81),(0,0,80),(1,.85,.68),1670,7,3)
light('Aisle',(-71,-3,104),(-44,-20,52),(1,.44,.19),26300,7,16)
light('Rafters',(69,-5,115),(43,-20,51),(.52,.84,1),32700,7,16)
burgundy=mat('Garnet rope',(.39,.009,.011),.431,5)
navy=mat('Royal rope',(.01,.062,.32),.41,5)
rope=mat('Rope',(.45,.42,.38),.37,5)
for j in range(4):
 tube([(-330,63,2+j*19.5),(330,130,2+j*19.5)],1.33,[navy,rope,rope,burgundy][j],0,24)
 for x in [-83,1.76,86]:
  y=63+(x+330)*67/660
  if j==0:tube([(x,y,1),(x,y,61)],.51,navy,0,16)
  tube([(x-1.28,y,2+j*19.5),(x+1.28,y,2+j*19.5)],1.386,rope,0,20)
cam=b.data.cameras.new('Ringside');o=b.data.objects.new('Ringside',cam);collection.objects.link(o);S.camera=o
o.location=(0,-271,59);target=V((0,-13,57))
o.rotation_euler=(target-o.location).to_track_quat('-Z','Y').to_euler();cam.lens=72;cam.clip_end=1800
cam.dof.use_dof=True;cam.dof.focus_distance=256;cam.dof.aperture_fstop=.017
cold=glow((.36,.621,1),7.5);warm=glow((1,.34,.11),10);dim=glow((.32,.54,.9),.67)
# An atmospheric falloff behind the ring. The cool tint rises towards the rig.
sky=b.data.materials.new('Haze');sky.use_nodes=True
nodes=sky.node_tree.nodes;link=sky.node_tree.links.new
pos=nodes.new('ShaderNodeNewGeometry')
xyz=nodes.new('ShaderNodeSeparateXYZ');link(pos.outputs['Position'],xyz.inputs[0])
mr=nodes.new('ShaderNodeMapRange');mr.inputs['From Min'].default_value=31;mr.inputs['From Max'].default_value=164
link(xyz.outputs[2],mr.inputs['Value'])
color=nodes.new('ShaderNodeValToRGB')
color.color_ramp.elements[0].color=(.002,.004,.009,1)
color.color_ramp.elements[1].color=(.044,.082,.143,1)
color.color_ramp.elements.new(.54).color=(.006,.015,.035,1)
link(mr.outputs[0],color.inputs[0])
em=nodes.new('ShaderNodeEmission');link(color.outputs[0],em.inputs[0])
link(em.outputs[0],nodes['Material Output'].inputs['Surface'])
mesh('Atmosphere',[(-490,468,-311),(490,468,-311),(490,468,355),(-490,468,355)],[(0,1,2,3)],sky)
for side in [-1,1]:
 for bank in range(3):
  for i in range(6):
   for j in range(2):
    ball((side*(9+bank*64+6.11*i),162,113+5.9*j-1.26*i-8*bank+side*1.7),(1.79,1,1.79),cold,n=12)
for i in range(422):
 x=U(-185,185);z=U(-1,91)
 ball((x,U(177,370),z),(.62,.63,.57),r.choice([dim]*8+[warm,cold]),n=8)
# A very light optical halo around the practical lights.
S.use_nodes=True
nt=S.node_tree
nt.nodes.clear()
src=nt.nodes.new('CompositorNodeRLayers');src.location=(-360,0)
gl=nt.nodes.new('CompositorNodeGlare');gl.glare_type='FOG_GLOW';gl.quality='HIGH'
gl.inputs['Threshold'].default_value=1.68
gl.inputs['Strength'].default_value=.193
gl.inputs['Size'].default_value=.52
comp=nt.nodes.new('CompositorNodeComposite');comp.location=(336,0)
nt.links.new(src.outputs['Image'],gl.inputs['Image'])
nt.links.new(gl.outputs['Image'],comp.inputs['Image'])
S.cycles.samples=96
S.cycles.adaptive_threshold=.020
S.cycles.adaptive_min_samples=16
S.render.filepath='//hero.png'
for screen in b.data.screens:
 for area in screen.areas:
  if area.type=='VIEW_3D':
   space=area.spaces.active
   space.overlay.show_overlays=False
   space.region_3d.view_perspective='CAMERA'
   space.shading.color_type='MATERIAL'
b.ops.object.select_all(action='DESELECT')
b.ops.wm.save_as_mainfile(filepath=os.path.abspath('faceoff.blend'))
b.ops.render.render(write_still=True)
