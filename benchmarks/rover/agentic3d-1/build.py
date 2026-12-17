import math,json,sys,subprocess
from math import sin,cos,radians
P,M,S={},{},{}
def mat(n,c,r=.32,k='matte'):
 M[n]=dict(kind=k,color='#'+c,roughness=r)
mat('Porcelain','fff0cf',.26)
mat('CreamTrim','d5be98')
mat('Lacquer','ed4939',.215)
mat('Bezel','852b26',.29)
mat('Glass','101e29',.145)
mat('Mint','75ffdb',.18)
mat('Glow','effffa',.22)
mat('Tire','282a30',.52)
mat('WheelInset','16191e',.38)
mat('Graphite','38404a',.27)
mat('Brass','e5a54b',.255,'metal')
mat('Champagne','ffce78',.23,'metal')
mat('Studio','e4e8eb',.78)
def part(n,m,p,d,s='cylinder',rot=(0,0,0),a=None):
 P[n]=dict(shape=s,material=m,position=p,dimensions=d,rotation=rot)
 if a:P[n]['asset']=a
def box(n,m,p,d,r,rot=(0,0,0),seg=7):
 a='round'+str(len(S))
 for key,v in S.items():
  if v.get('size')==d and v.get('radius')==r:a=key;break
 S[a]=dict(kind='roundedBox',size=d,radius=r,segments=seg)
 part(n,m,p,d,'procedural',rot,a)
def disc(n,m,p,w,h,rot=(0,0,0)):part(n,m,p,[w,w,h],'cylinder',rot)
def ball(n,m,p,w):part(n,m,p,[w]*3,'sphere')
part('Seamless','Studio',[0,0,-1],[1800,1800,2],'box')
box('Belly','Graphite',[0,0,26],[62,97,20],9)
box('Hull','Porcelain',[0,0,41],[74,108,36],13)
box('Deck','CreamTrim',[0,-4,58],[55,77,4],1.95)
box('DeckCap','Porcelain',[0,-4,59],[54,76,4],1.98)
for i in range(3):
 y=(i-1)*7
 box('VentRim'+str(i),'CreamTrim',[36.3,y,44],[2,4.9,14],.99)
 box('Vent'+str(i),'WheelInset',[36.8,y,44],[1.3,3.3,12],.64)
box('FrontRecess','CreamTrim',[0,-52,41],[50,5,14],2.49)
box('FrontGrille','Graphite',[0,-52.7,41],[47,5,11.5],2.45)
for x in [-17,17]:
 disc('LampRing'+str(x),'Brass',[x,-55,41],8,1.8,(90,0,0))
 disc('Lamp'+str(x),'Glow',[x,-56,41],6,1,(90,0,0))
S['rubber']={'kind':'lathe','profile':[[0,-11],[16,-11],[18,-10.7],[20,-9.7],[21.4,-8],[22,-6],[22,6],[21.4,8],[20,9.7],[18,10.7],[16,11],[0,11]]}
for y,row in [(-35,'Fore'),(35,'Aft')]:
 disc(row+'Axle','Graphite',[0,y,24],17,96,(0,90,0))
 for side,hand in [(1,'Right'),(-1,'Left')]:
  n=row+hand
  x=48.5*side
  axis=(0,90*side,0)
  part(n+'Tire','Tire',[x,y,24],[44,44,22],'procedural',axis,'rubber')
  for i in range(18):
   a=i*20
   t=radians(a)
   box(n+'Tread%02d'%i,'Tire',[x,y-22.3*sin(t),24+22.3*cos(t)],[18.6,5.4,3.4],1.35,(a,0,0),3)
  for label,m,u,w,h in [('Well','WheelInset',10.9,32,1.2),('Rim','Brass',11.6,27.5,1.6),('Ring','Champagne',12.4,25,1),('Hub','Brass',13,22.7,1.6),('Socket','Graphite',14,10,1.6),('Button','Champagne',15,7,1.7)]:
   disc(n+label,m,[x+side*u,y,24],w,h,axis)
  for i in range(5):
   t=radians(i*72)
   disc(n+'Stud'+str(i),'Champagne',[x+side*13.9,y+8*sin(t),24+8*cos(t)],2,1,axis)
for label,m,z,w,h in [('Base','Graphite',61,35,4),('Swivel','Brass',64,29,4),('Neck','Graphite',68,23,6)]:
 disc(label,m,[0,-9,z],w,h)
yaw=17
t=radians(yaw)
def loc(x,y,z):return [x*cos(t)-y*sin(t),-9+y*cos(t)+x*sin(t),z]
def head(n,m,x,y,z,d,r):box(n,m,loc(x,y,z),d,r,(0,0,yaw),10)
head('Helmet','Lacquer',0,0,93,[79,44,49],13)
head('Inset','Bezel',0,-14,93,[68,20,39],8.3)
head('Visor','Glass',0,-15,93,[65,20,36],8)
for x in [-14,14]:
 head('Eye'+str(x),'Mint',x,-21.4,93.5,[10.5,11,19],5.2)
 ball('Spark'+str(x),'Glow',loc(x-1,-26,97),4.7)
for label,m,z,w,h in [('AerialMount','Bezel',117,12,3),('AerialFoot','Brass',119,9,3),('Aerial','Graphite',130,2.8,21)]:
 disc(label,m,loc(23,5,z),w,h)
ball('Beacon','Lacquer',loc(23,5,141),6*2)
scene=dict(version=1,name='Pip',generator='assembly',parameters={},materials=M,shapes=S,parts=P,camera=dict(eye=[224,-241,138],target=[0,0,63],span=193),lights=dict(key=dict(position=[-130,-180,280],size=165,power=300000,color='#fff6ed'),fill=dict(position=[200,-65,165],size=140,power=158000,color='#e4eeff'),rim=dict(position=[30,160,225],size=120,power=245000,color='#fff6ea')),exposure=.65)
json.dump(scene,open('first.json','w'),indent=2)
subprocess.run(['./studio','replace',json.dumps(dict(base=int(sys.argv[1]),label='Rover',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio')),separators=(',',':'))],check=True)
