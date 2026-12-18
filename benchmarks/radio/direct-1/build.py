import math,json,subprocess,sys,shutil
from pathlib import Path
scene=dict(version=1,name="Lagoon",generator="assembly",parameters={},materials={},shapes={},parts={},
 camera=dict(eye=[350,-810,268],target=[0,-2,19],span=354),
 lights=dict(key=dict(position=[-225,-310,350],size=275,power=745000,color="#fff8eb"),
 fill=dict(position=[305,-100,165],size=170,power=285000,color="#ebf5ff"),
 rim=dict(position=[-60,210,270],size=190,power=480000,color="#ffffff")),exposure=.74)
def mat(n,c,r=.24,m=True):
 scene["materials"][n]=dict(kind="metal" if m else "matte",color="#"+c,roughness=r)
mat("jade","54A48D",.31)
mat("deep","105348",.3)
mat("nickel","D7DFDE",.19)
mat("satin","C9D2CF",.34)
mat("edge","758483",.23)
mat("ink","101B20",.38,False)
mat("rubber","1A2C2A",.57,False)
mat("glass","122D33",.16)
mat("ivory","FFF0CA",.33,False)
mat("signal","FF4126",.24,False)
front=[90,0,0]
def part(n,s,m,p,d,rot=None):
 a=dict(shape=s,material=m,position=p,dimensions=d)
 if rot:a['rotation']=rot
 scene['parts'][n]=a
 return a
def proc(n,m,p,d,shape,rot=None):
 scene['shapes'][n]=shape
 part(n,'procedural',m,p,d,rot)['asset']='shapes.'+n
def box(n,m,p,d,r=0):
 if r:proc(n,m,p,d,dict(kind='roundedBox',size=d,radius=r,segments=9))
 else:part(n,'box',m,p,d)
def cyl(n,m,p,r,h,rot=None):
 part(n,'cylinder',m,p,[2*r,2*r,h],rot)
def disc(n,m,x,y,z,r,h,b=0):
 if not b:return cyl(n,m,[x,y,z],r,h,front)
 profile=[[0,0],[r,0],[r,h-b]]
 for i in range(1,9):
  t=i*math.pi/16
  profile.append([r-b+b*math.cos(t),h-b+b*math.sin(t)])
 profile.append([0,h])
 proc(n,m,[x,y,z],[2*r,2*r,h],dict(kind='lathe',profile=profile),front)
box("cabinet","jade",[0,0,0],[268,88,156],19)
for side,x in [('left',-85),('right',85)]:
 box(side+'_shoe','rubber',[x,0,-80],[38,53,8],3.9)
 for tag,m,r,z,h in [('washer','deep',12,78,2),('socket','nickel',11,80,3),('pillar','nickel',6.7,96,31),('cap','nickel',9,109,4)]:
  cyl(side+'_'+tag,m,[x,0,z],r,h)
box('carry_grip','jade',[0,0,119],[196,25,20],9.9)
for tag,m,y,r,h,b in [('seal','deep',-44,66,3,1),('surround','nickel',-46.5,64.8,5,2.4),('reveal','edge',-49,61,1.5,.6),('inner_lip','satin',-50,60,1.6,.7),('cloth','ink',-50.8,58,1,0)]:
 disc('speaker_'+tag,m,-55,y,0,r*.96,h,b)
for i in range(-12,13):
 z=i*4.37
 w=2*math.sqrt(55.95**2-z*z)
 box('grille_%02d'%(i+12),'satin',[-55,-52,z],[w,2.5,2.93],1.13)
for tag,m,y,w,d,h,r in [('seal','deep',-44,108,6,54,2.9),('frame','nickel',-46,105,8,51,3.9),('gasket','ink',-49,100,5,46,2.4),('lens','glass',-50,97,4,43,1.9)]:
 box('tuner_'+tag,m,[67,y,30],[w,d,h],r)
for j in range(41):
 h=10 if j%5==0 else 6 if j%2==0 else 4
 box('fm_%02d'%j,'ivory',[24+j*2.15,-52.2,43-h/2],[.85 if j%5==0 else .48,.55,h])
for j in range(31):
 h=7 if j%5==0 else 3.5
 box('am_%02d'%j,'satin',[24+j*86/30,-52.2,17+h/2],[.65,.55,h])
box('scale','ivory',[67,-52.25,28.5],[87,.6,.8])
box('pointer','signal',[78,-52.85,30],[1.9,1.6,38],.72)
disc('pointer_hub','signal',78,-53.6,28.5,2.3,1,.4)
for k,x in [('volume',39),('tuning',95)]:
 for tag,m,y,r,h,b in [('seat','deep',-44,22,3,1.3),('escutcheon','nickel',-46,20.8,3,1),('gap','ink',-48,18.8,2,.5),('drum','edge',-54,17.8,12,1),('rim','nickel',-60,18,4,1.8),('face','satin',-62,15.5,1.2,.55)]:
  disc(k+'_'+tag,m,x,y,-31,r,h,b)
 for j in range(44):
  t=j*math.pi/22
  cyl(k+'_rib_%02d'%j,'nickel',[x+17.8*math.cos(t),-54,-31+17.8*math.sin(t)],.84,10,front)
 angle=-32 if x==39 else 37
 t=math.radians(angle)
 part(k+'_index','box','ink' if x==39 else 'signal',[x+11.8*math.sin(t),-62.65,-31+11.8*math.cos(t)],[1.7,.45,6],[0,angle,0])
Path('first.json').write_text(json.dumps(scene,indent=2))
req=dict(base=int(sys.argv[1]),label='Radio',scene=scene,select=[],deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio'))
result=subprocess.run(['./studio','replace','-'],input=json.dumps(req),text=True,stdout=subprocess.PIPE)
print(result.stdout[:1500],flush=True)
result.check_returncode()
receipt=json.loads(result.stdout)
def manifest(obj):
 if isinstance(obj,dict):
  for value in obj.values():
   path=manifest(value)
   if path:return path
 if isinstance(obj,str) and obj.endswith('delivery.json'):return Path(obj).parent
folder=manifest(receipt)
if folder:
 for src,dst in [('render.png','first.png'),('model.glb','first.glb')]:shutil.copyfile(folder/src,dst)
