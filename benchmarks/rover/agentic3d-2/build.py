import json, math, sys, subprocess
from math import sin,cos,pi
M={}
def paint(name,color,r=.32,metal=False):
 M[name]=dict(kind='metal' if metal else 'matte',color='#'+color,roughness=r)
paint('porcelain','FFF0D3',.26)
paint('creamTrim','D8C6AA')
paint('coral','F34939',.23)
paint('redTrim','AC3026')
paint('rubber','262932',.52)
paint('graphite','393E49',.29,True)
paint('seal','131A24',.38)
paint('glass','091625',.14)
paint('brass','E8A54A',.24,True)
paint('gold','FFCE73',.28,True)
paint('mint','9CFFDF',.18)
paint('spark','EEFFFA',.16)
paint('jade','268F89',.25)
paint('floor','FCFDFF',.78)
P={}; S={}
def part(n,m,p,d,k='cylinder',rot=(0,0,0)):
 a=P[n]=dict(material=m,position=p,dimensions=d,rotation=rot)
 if isinstance(k,(int,float)):
  S[n]=dict(kind='roundedBox',size=d,radius=k,segments=8)
  a.update(shape='procedural',asset=n)
 elif isinstance(k,list):
  S[n]=dict(kind='lathe',profile=k,segments=80)
  a.update(shape='procedural',asset=n)
 else:a['shape']=k
def disc(n,m,p,w,h,rot=(0,0,0)):part(n,m,p,[w,w,h],'cylinder',rot)
def ball(n,m,p,w):part(n,m,p,[w]*3,'sphere')
part('Studio','floor',(0,0,-2),(1500,1500,4),'box')
part('Underbody','graphite',(0,0,33),(78,116,22),10)
part('LowerTrim','creamTrim',(0,0,38),(89,123,17),8)
part('Hull','porcelain',(0,0,53),(92,126,38),14)
part('FrontBumper','graphite',(0,-60,40),(66,12,12),5)
part('BumperInlay','brass',(0,-65,40),(42,3,4),1.45)
for s,side in [(-1,'Left'),(1,'Right')]:
 axis=(0,90*s,0)
 for i in range(3):
  n=side+'Vent'+str(i)
  part(n+'Lip','creamTrim',(s*45.85,(i-1)*8,55),(2,5.3,16),.96,(-12,0,0))
  part(n,'seal',(s*46.48,(i-1)*8,55.3),(1,3.5,13.8),.49,(-12,0,0))
 for label,y in [('Front',-40),('Rear',40)]:
  n=side+label
  def axle(tag,m,x,r,l):disc(n+tag,m,(s*(x+8.5),y,27),r*2,l,axis)
  axle('Axle','graphite',34,10,34)
  prof=[[0,-14],[19,-14],[21,-13.6],[23,-12.4],[24.3,-10],[24.6,-8],[24.6,8],[24.3,10],[23,12.4],[21,13.6],[19,14],[0,14]]
  part(n+'Tire','rubber',(s*60.5,y,27),(49.2,49.2,28),prof,axis)
  for i in range(18):
   a=i*pi/9
   part(n+'Tread%02d'%i,'rubber',(60.5*s,y-24.7*sin(a),27+24.7*cos(a)),(24,6.6,4.6),1.6,(i*20,0,0))
  axle('Rim','graphite',65.8,16.6,2)
  axle('Seat','seal',66.7,14,1)
  axle('Hub','brass',67.5,12.4,2.4)
  axle('Ring','gold',68.7,10.6,.6)
  axle('Dish','brass',69,9.6,.6)
  axle('Pin','graphite',69.5,5,1.6)
  axle('Cap','gold',70.4,3.3,.9)
 for tag,m,y,r,l in [('Socket','creamTrim',-62,6,3),('Light','brass',-64,4.6,2),('Lens','spark',-65,3.5,1)]:
  disc(side+tag,m,(s*26,y,55),r*2,l,(90,0,0))
for n,m,z,w,h in [('Turntable','creamTrim',72,49,4),('NeckBase','graphite',75,40,4),('Pivot','brass',81,29,10),('Collar','seal',85,37,5)]:
 disc(n,m,(0,-10,z),w,h)
yaw=13
a=math.radians(yaw)
def pos(x,y,z):return (x*cos(a)-y*sin(a),x*sin(a)+y*cos(a)-10,z)
def head(n,m,x,y,z,d,r):part(n,m,pos(x,y,z),d,r,(0,0,yaw))
head('Helmet','coral',0,0,115,(96,58,62),17)
head('VisorLip','redTrim',0,-17,115,(85,28,51),13.8)
head('VisorSeal','seal',0,-19,115,(82,27,48),13)
head('Visor','glass',0,-21,115,(79,25,45),12)
for s,side in [(-1,'Left'),(1,'Right')]:
 for tag,m,x,w,h in [('Port','redTrim',47,26,4),('Cover','coral',49,23,4),('Rivet','brass',51,10,2)]:
  disc(side+tag,m,pos(x*s,1,115),w,h,(0,90*s,yaw))
 head(side+'EyeBorder','jade',s*17,-27.5,116,(13,13,23),6.45)
 head(side+'Eye','mint',s*17,-30.6,116,(11.6,12,21.6),5.7)
 ball(side+'Catchlight','spark',pos(s*17-1.6,-36.2,121),3.1)
disc('AntennaBase','redTrim',pos(-30,4,145),13,5)
disc('AntennaFerrule','brass',pos(-30,4,148),9,4)
disc('Aerial','graphite',pos(-30,4,160),3.3,23)
ball('Beacon','coral',pos(-30,4,173),7.5*2)
scene=dict(version=1,name='Pip',generator='assembly',parameters={},materials=M,shapes=S,parts=P,camera=dict(eye=[245,-315,186],target=[0,0,81],span=223),lights=dict(key=dict(position=[-145,-210,310],size=168,power=260000,color='#FFF5E9'),fill=dict(position=[245,-100,180],size=155,power=133000,color='#E5F2FF'),rim=dict(position=[50,180,255],size=130,power=210000,color='#FFF8EB')),exposure=.78)
json.dump(scene,open('first.json','w'),indent=2)
req=dict(base=int(sys.argv[1]),label='Rover',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio'))
subprocess.run(['./studio','replace',json.dumps(req,separators=(',',':'))],check=True)
