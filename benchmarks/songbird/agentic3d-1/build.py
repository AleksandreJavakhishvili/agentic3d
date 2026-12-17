import json,math,subprocess,sys
from math import cos,sin,radians
M={}; P={}; S={}
def mat(name,c,r,k='matte'):
 M[name]=dict(kind=k,color='#'+c,roughness=r)
mat('Lagoon','087D83',.19)
mat('Jade','16A39F',.22)
mat('Petrol','084859',.21)
mat('Mint','70D4BA',.22)
mat('Porcelain','FFE7BB',.25)
mat('Brass','E9AA49',.24,'metal')
mat('Gold','FFCE71',.19,'metal')
mat('Bronze','9B5321',.29,'metal')
mat('Ink','071429',.11)
mat('Spark','FFFFF7',.16)
mat('Clementine','FF7919',.2)
mat('Tangerine','D94A0D',.24)
mat('Paper','FFF9EE',.7)
def part(n,m,p,d,r=(0,0,0),s='sphere'):
 a=P[n]=dict(material=m,position=p,dimensions=d,rotation=r,shape=s)
 if s in S:a.update(shape='procedural',asset=s)
def rod(n,m,p,w,h,r=(0,0,0)):part(n,m,p,[w,w,h],r,'cylinder')
def aim(x,y,z):
 return [math.degrees(math.atan2(-y,z)),math.degrees(math.asin(x)),0]
def ring(n,m,p,D,t,r):
 count=40
 radius=(D-t)/2
 for i in range(count):
  a=math.tau*i/count
  u,v=cos(radians(r[2])),sin(radians(r[2]))
  center=[p[0]+radius*u*cos(a),p[1]+radius*v*cos(a),p[2]+radius*sin(a)]
  axis=aim(-u*sin(a),-v*sin(a),cos(a))
  rod(n+'Arc%02d'%i,m,center,t,D*math.tan(math.pi/count)+.02,axis)
part('Studio','Paper',[0,0,-1],[1800,1800,2],s='box')
part('Hull','Lagoon',[0,0,39],[76,57,55],[0,10,0])
part('Bib','Porcelain',[-10,0,36],[63,53,48],[0,13,0])
part('Crown','Lagoon',[-21,0,60],[50,50,49])
for i in range(-1,2):
 part('Plume'+str(i),'Petrol' if i else 'Lagoon',[45,i*8,43-abs(i)*2],[46-abs(i)*7,13,8],[0,-24,i*17])
 part('PlumeInlay'+str(i),'Jade' if i else 'Mint',[51,i*10,48-abs(i)*2],[22-abs(i)*6,7,4],[0,-24,i*17])
for f,label in [(-1,'Port'),(1,'Starboard')]:
 def piece(n,m,x,y,z,d,r=(0,0,0)):part(label+n,m,[x,f*y,z],d,r)
 rod(label+'Leg','Brass',[-4,f*12,11],4.6,17)
 rod(label+'Cuff','Bronze',[-4,f*12,7],6,3)
 rod(label+'Anklet','Gold',[-4,f*12,6],6.4,1)
 piece('Foot','Brass',-6,12,3.4,[19,11,6.6])
 for j in range(-1,2):
  piece('Toe'+str(j),'Brass',-13,12+j*3.5,2.25,[16-abs(j)*3,5.5,4.5],[0,0,-f*j*14])
 piece('WingShadow','Petrol',6,24,40,[49,12,32],[0,-6,-f*10])
 for i,(x,y,z,l,c) in enumerate([(17,25,34,31,'Jade'),(20,26,40,35,'Lagoon'),(19,26,46,37,'Jade')]):
  piece('Flight'+str(i),c,x,y,z,[l,10,11],[0,5-i*7,-f*17])
 piece('Wing','Lagoon',0,28,42,[34,13,31],[0,0,0])
 piece('Shoulder','Jade',-3,30,46,[26,10,20],[0,10,0])
 for i in range(3):
  piece('Mark'+str(i),'Mint',3+i*4,34-i*.69,39+i*2,[5,1.8,2.35],[0,-28,-f*12])
 for name,m,y,w,h in [('Socket','Petrol',34,10,1.5),('Bezel','Gold',35,8,1.5),('Pin','Brass',36,5,1.4)]:
  rod(label+name,m,[-6,f*y,46],w,h,[90,0,0])
 piece('Slot','Bronze',-6,36.7,46,[3.6,.5,.7],[0,-35,0])
 angle=192-f*48
 u,v=cos(radians(angle)),sin(radians(angle))
 for name,m,dist,w,h in [('Orbit','Petrol',23.35,14,2),('Rim','Gold',24.05,12.6,1.6),('Eye','Ink',24.55,10.8,4.8)]:
  part(label+name,m,[-21+u*dist,v*dist,64],[w,w,h],aim(u*cos(radians(9)),v*cos(radians(9)),sin(radians(9))))
 part(label+'Gleam','Spark',[-21+u*26.45-v*1.45,v*26.45+u*1.45,66],[2.65]*3)
 part(label+'Glint','Spark',[-21+u*26.7+v*1.5,v*26.7-u*1.5,63.5],[1.1]*3)
u,v=cos(radians(192)),sin(radians(192))
for n,m,l,z,d in [('Lower','Tangerine',28,55,[14,13,5.8]),('Smile','Bronze',29,56.6,[14,14,1.6]),('Upper','Clementine',29,58.6,[18,16,6.8])]:
 part('Bill'+n,m,[-21+u*l,v*l,z],d,[0,9,192])
for name,m,z,w,h in [('Mount','Petrol',60,12,9),('Flange','Brass',64.5,11,3),('Seal','Bronze',66,8,2),('Stem','Gold',72,4.8,14),('Ferrule','Brass',78,7,4)]:
 rod('Key'+name,m,[20,0,z],w,h)
for f,n in [(-1,'Left'),(1,'Right')]:
 ring('Key'+n,'Brass',[20+f*8.45,f*-5.49,86],21.6,4.1,[90,0,-33])
part('KeyBridge','Gold',[20,0,81],[8,5,10],[0,0,-33])
scene=dict(version=1,name='Tidepool',generator='assembly',parameters={},materials=M,shapes=S,parts=P,camera=dict(eye=[-126,-200,111],target=[4,0,46],span=131),lights={
 'key':dict(position=[-95,-100,170],size=95,power=76000,color='#FFF3DF'),
 'fill':dict(position=[90,-65,107],size=72,power=35000,color='#D8F3FF'),
 'rim':dict(position=[38,85,145],size=70,power=83000,color='#FFF4DC')},exposure=.8)
json.dump(scene,open('first.json','w'),indent=2)
subprocess.run(['./studio','replace',json.dumps(dict(base=int(sys.argv[1]),label='Bird',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='smooth')))],check=True)
