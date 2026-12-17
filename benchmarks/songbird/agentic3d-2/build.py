import math,json,sys,subprocess
from math import sin,cos,radians
P={}; M={}; S={}
def mat(n,c,r=.26,k='matte'): M[n]=dict(kind=k,color='#'+c,roughness=r)
mat('lagoon','087F85',.19);mat('deep','064657',.22);mat('jade','15A6A2',.21);mat('foam','66D1BE',.24)
mat('ivory','FFE7B6',.29);mat('bill','FF7919',.21);mat('mandarin','DD4A10',.23)
mat('brass','F4B74F',.22,'metal');mat('honey','AE601C',.29,'metal');mat('ink','071822',.13);mat('shine','FFFFFF',.12);mat('paper','FFF9F1',.8)
def part(n,m,p,d,r=(0,0,0),s='sphere'):
 a=P[n]=dict(shape=s if s not in S else 'procedural',material=m,position=p,dimensions=d,rotation=r)
 if s in S:a['asset']=s
def cyl(n,m,p,d,r=(0,0,0)):part(n,m,p,d,r,'cylinder')
def lathe(n,prof):S[n]=dict(kind='lathe',profile=prof,segments=80)
lathe('beak',[[0,-7],[6,-7],[7,-6],[7.2,-4],[6.8,-2],[5.6,1],[3.8,4],[1.6,6.4],[.7,6.9],[0,7]])
part('studio','paper',[0,0,-1],[3000,3000,2],s='box')
part('body','lagoon',[0,0,42],[84,64,62],[0,12,0])
part('bib','ivory',[-15,0,41],[59,57,58],[0,12,0])
part('head','lagoon',[-23,0,70],[55,54,54])
for i,(x,z,l,w,ang) in enumerate([(-50,65,16,15,-4),(-49,61.8,13,13,7)]):
 part('bill'+str(i),['bill','mandarin'][i],[x,0,z],[6.8 if not i else 4.8,w,l],[0,-90+ang,0],'beak')
for side in [-1,1]:
 t='near' if side<0 else 'far'
 def eye(rad,off=0,dz=0):return [-23-.707*rad+.707*off,side*.707*(rad+off),73+dz]
 rot=[-side*45,-90,0]
 for n,m,rad,d,h in [('recess','deep',26,15,2.4),('bezel','brass',26.9,13.7,1.7),('pupil','ink',27.6,11.8,5.6)]:
  part(t+n,m,eye(rad),[d,d,h],rot)
 part(t+'glint','shine',eye(29.95,-1.7,2),[2.45]*3)
 part(t+'spark','shine',eye(30,1.7,-.65),[1.05]*3)
 # Tail fan
 part(t+'rectrix','deep',[48,side*9,45],[47,15,9],[0,-21,side*15])
 part(t+'tailInlay','jade',[51,side*10,48],[38,12,6],[0,-21,side*15])
 # Flight feathers and coverts
 def wing(n,m,x,y,z,l,b,h,a,sweep):
  part(t+n,m,[x,side*y,z],[l,b,h],[0,a,-side*sweep])
 wing('wingBase','deep',7,27,43,59,13,35,7,8)
 for i,(x,y,z,l,a,m) in enumerate([(15,30,34,44,12,'lagoon'),(18,30,41,49,4,'jade'),(17,30,48,52,-4,'foam')]):
  wing('primary'+str(i),m,x,y-1,z,l,10,12,a,14)
 wing('mantle','lagoon',-2,33,46,36,15,29,12,2)
 for j in range(3):
  wing('fleck'+str(j),'brass',-5+j*4,40.24,48-j*2,4,1.2,1.7,28,0)
 # feet
 y=side*13
 cyl(t+'leg','brass',[-5,y,12],[5,5,19])
 cyl(t+'cuff','honey',[-5,y,6],[7,7,3])
 part(t+'heel','brass',[-4,y,3.1],[19,11,6.2])
 for j in [-1,0,1]:
  part(t+'toe'+str(j),'brass',[-12,y+j*4,2.65],[20 if j else 24,5.8,5.3],[0,0,-j*19])
part('train','lagoon',[52,0,50],[49,15,9],[0,-27,0])
# Key
x,y=26,-7
cyl('spindle','brass',[x,y,69],[5.5,5.5,35])
for n,z,d,h,m in [('socket',58,12,7,'honey'),('flange',62,11,2,'brass'),('neck',64,8,2,'brass'),('stop',80,8,3,'brass')]:
 cyl(n,m,[x,y,z],[d,d,h])
part('bridge','brass',[x,y,87],[8,6,14])
for j in [-1,1]:
 n=24
 def ring(i):
  angle=2*math.pi*i/n
  u=j*9.4+8.35*cos(angle)
  return [x+.839*u,y-.545*u,89+8.35*sin(angle)]
 for i in range(n):
  v,w=ring(i),ring(i+1)
  dx,dy,dz=[b-a for a,b in zip(v,w)]
  length=math.dist(v,w)
  rot=[-math.degrees(math.asin(dy/length)),math.degrees(math.atan2(dx,dz)),0]
  label='bow_'+str(j)+'_'+str(i)
  cyl(label,'brass',[(a+b)/2 for a,b in zip(v,w)],[4.55,4.55,length+.08],rot)
  part(label+'_join','brass',v,[4.55]*3)
scene=dict(version=1,name='Laguna',generator='assembly',parameters={},materials=M,shapes=S,parts=P,camera=dict(eye=[-148,-239,117],target=[9,0,50],span=147),lights={},exposure=.58)
for n,p,size,power,c in [('key',[-110,-130,205],115,114000,'fff4e7'),('fill',[130,-90,110],100,49000,'e3f6ff'),('rim',[65,110,175],95,111000,'fff5dd')]:
 scene['lights'][n]=dict(position=p,size=size,power=power,color='#'+c)
json.dump(scene,open('first.json','w'),indent=2)
subprocess.run(['./studio','replace',json.dumps(dict(base=int(sys.argv[1]),label='Bird',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='smooth')))],check=True)
