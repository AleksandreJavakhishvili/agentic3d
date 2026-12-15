import bpy as b, math as m
from mathutils import Vector as V
B=b.ops
O=B.object
P=B.mesh
C=b.context
O.select_all(action='SELECT')
O.delete()
S=C.scene
def mat(c,a=0,r=.3):
 t=b.data.materials.new('Finish')
 t.use_nodes=True
 p=t.node_tree.nodes.get('Principled BSDF').inputs
 p[0].default_value=(*c,1)
 p['Metallic'].default_value=a
 p['Roughness'].default_value=r
 return t
A=mat((.89,.135,.009),.6,.23)
K=mat((.009,.011,.014),.25)
T=mat((.017,)*3,0,.54)
G=mat((.019,.037,.049),.53,.115)
H=mat((.64,.69,.73),.88,.19)
L=mat((.8,.85,.86),.48,.16)
def done(t,d=0):
 o=C.object
 o.data.materials.append(t)
 if d:
  e=o.modifiers.new('Edge','BEVEL')
  e.width=d
  e.segments=4
  o.modifiers.new('N','WEIGHTED_NORMAL')
 else:O.shade_smooth()
 return o
def box(t,x,y,z,u,v,w,d=.01):
 P.primitive_cube_add(size=1,location=(x,y,z))
 o=C.object
 o.dimensions=u,v,w
 O.transform_apply(location=False,rotation=False,scale=True)
 return done(t,d)
def tube(t,r,*q):
 c=b.data.curves.new('Trim','CURVE')
 c.dimensions='3D'
 c.bevel_depth=r
 a=c.splines.new('POLY')
 a.points.add(len(q)-1)
 for p,v in zip(a.points,q):p.co=(*v,1)
 o=b.data.objects.new('Trim',c)
 C.collection.objects.link(o)
 c.materials.append(t)
def loft(t,Q,d=0):
 n=len(Q[0])
 f=[]
 for i in range(len(Q)-1):
  for j in range(n):
   a=i*n+j
   h=i*n+(j+1)%n
   f.append((a,h,h+n,a+n))
 f.extend([tuple(reversed(range(n))),tuple(range(len(Q)*n-n,len(Q)*n))])
 o=b.data.meshes.new('Shell')
 o.from_pydata(sum(Q,[]),[],f)
 u=b.data.objects.new('Shell',o)
 C.collection.objects.link(u)
 C.view_layer.objects.active=u
 O.select_all(action='DESELECT')
 u.select_set(True)
 done(t,d)
Q=[]
for i in range(441):
 x=i/100-2.2
 a=abs(abs(x)-1.38)
 g=m.exp(-5*a*a)
 e=max(0,abs(x)-1.72)
 w=.904+.065*g-.32*e*e
 h=.92+.113*g+.034*x-.211*e
 l=.19
 if a<.455:l=.39+.446*m.sqrt(1-(a/.46)**2)
 z=.864+.031*x-.17*e
 R=[(0,z+.014),(.51,z),(.68,z+.015),(w-.111,h-.022),(w-.052,h),(w-.016,h-.026),(w,h-.079),(w+.004,h-.098),(w,l+(h-.105-l)*.93),(w-.042,l),(w-.14,l)]
 Q.append([(x,s*y,bz) for s in (-1,1) for y,bz in (R if s<0 else R[::-1])][1:])
loft(A,Q)
def ring(x,y,z,w):
 return [(x,-w,z),(x,w,z),(y,w,z),(y,-w,z)][::-1]
loft(G,[ring(-1.09,1.66,.824,.826),ring(-.29,.788,1.398,.648)],.048)
loft(A,[ring(-.35,.85,1.367,.681),ring(-.276,.772,1.434,.642),ring(-.17,.68,1.451,.544)],.027)
def disk(t,x,y,z,r,d,j=0):
 P.primitive_cylinder_add(vertices=64,radius=r,depth=d,location=(x,y,z),rotation=(1.571*(1-j),1.571*j,0))
 done(t,.035 if t==T else .006)
for s in [-1,1]:
 def line(t,r,*q):tube(t,r,*[(x,s*y,z) for x,y,z in q])
 line(K,.004,*[(x,.51,.864+.031*x-.17*max(0,-x-1.72)) for x in [-2.19,-1.72,-1.04]])
 line(A,.035,(-1.04,.805,.84),(-.304,.645,1.38),(.795,.645,1.38),(1.53,.77,.92))
 line(A,.052,(.704,.659,1.36),(1.36,.785,.946))
 line(K,.023,(.48,.657,1.38),(.51,.816,.9))
 line(H,.011,(-.98,.82,.873),(.3,.81,.899),(1.38,.792,.949))
 line(K,.006,(-.81,.891,.91),(-.794,.933,.77),(-.77,.89,.35),(-.69,.872,.267),(.58,.872,.267),(.741,.895,.37),(.79,.923,.809),(.78,.89,.959))
 box(H,.533,s*.912,.808,.196,.038,.031)
 line(K,.026,(-.72,.811,.911),(-.675,1,1.02))
 box(A,-.69,s*1.029,1.044,.164,.211,.108,.05)
 box(K,.01,s*.87,.191,1.83,.06,.061)
 for x in [-1.38,1.38]:
  q=[]
  for i in range(-45,46):
   a=i/100
   q.append((x+a,.872+.065*m.exp(-5*a*a),.39+.446*m.sqrt(1-(a/.46)**2)))
  line(A,.016,*q)
  def D(t,y,r,d):disk(t,x,s*y,.39,r,d)
  D(T,.816,.39,.277)
  D(K,.956,.284,.018)
  D(H,.965,.266,.022)
  D(K,.979,.239,.009)
  for i in range(16):
   a=i*m.pi/8
   box(H,x+.144*m.sin(a),s*.99,.39+.144*m.cos(a),.027,.036,.205,.007).rotation_euler.y=a
  D(H,1,.078,.056)
  D(K,1.032,.046,.012)
box(K,-2.209,0,.56,.078,1.659,.294,.038)
for i in range(7):box(T,-2.254,0,.47+i*.03,.027,.914,.011)
for s in [-1,1]:
 for y in [.56,.726]:
  for t,x,r in [(H,-2.253,.084),(K,-2.263,.075),(L,-2.271,.066)]:disk(t,x,s*y,.565,r,.021,1)
 box(mat((1,.245,.015),.2),-2.21,s*.638,.308,.042,.251,.062)
box(K,-2.217,0,.394,.148,1.802,.079,.034)
box(H,-2.292,0,.414,.015,1.731,.015)
box(K,-2.214,0,.292,.046,.84,.098)
box(K,-2.18,0,.178,.217,1.773,.048)
P.primitive_plane_add(size=200)
done(mat((.235,)*3,0,.72))
def aim(o):o.rotation_euler=(V((0,0,.66))-o.location).to_track_quat('-Z','Y').to_euler()
O.camera_add(location=(-6.85,-7.9,3.48))
S.camera=C.object
aim(S.camera)
S.camera.data.lens=70
for x,y,z,w in [(-3,-4,6,690),(2,3,5,950),(-4,3,2,390)]:
 O.light_add(type='AREA',location=(x,y,z))
 o=C.object
 aim(o)
 o.data.energy=w
 o.data.shape='RECTANGLE'
 o.data.size=5
 o.data.size_y=2
S.world.use_nodes=True
S.world.node_tree.nodes.get("Background").inputs[0].default_value=(.39,.39,.39,1)
S.render.engine='CYCLES'
S.cycles.samples=64
p=C.preferences.addons['cycles'].preferences
try:
 p.compute_device_type='METAL'
 p.get_devices()
 for d in p.devices:
  d.use=d.type=='METAL'
  if d.use:S.cycles.device='GPU'
except:pass
R=S.render
R.resolution_x=960
R.resolution_y=600
R.resolution_percentage=100
R.filepath='//result.png'
B.wm.save_as_mainfile(filepath=__import__('os').path.abspath('Coupe.blend'))
B.render.render(write_still=True)
