import math as m,json,subprocess,sys
P={}; S={}; M={}
def mat(n,c,r,k='metal'): M[n]=dict(kind=k,color='#'+c,roughness=r)
mat('enamel','1B406D',.32)
mat('blue','1B406D',.26)
mat('edge','ACC0CE',.26)
mat('chrome','DFE7EE',.17)
mat('graphite','202936',.29)
mat('shadow','090E19',.38,'matte')
mat('rubber','192537',.46,'matte')
mat('ridge','42536A',.36)
mat('ruby','DA1724',.22,'matte')
mat('optics','142D4A',.12)
mat('coating','123852',.115)
mat('iris','080F22',.11)
mat('amber','E7AD5D',.23)
mat('porcelain','F2F3F6',.78,'matte')
def part(n,k,c,p,d,r=(0,0,0),a=None):
 P[n]=dict(shape=k,material=c,position=p,dimensions=d,rotation=r)
 if a: S[n]=a;P[n]['asset']='shapes.'+n
def box(n,c,p,d,b=0,r=(0,0,0)):
 if b>=.3:part(n,'procedural',c,p,d,r,dict(kind='roundedBox',size=d,radius=b,segments=4))
 else:part(n,'box',c,p,d,r)
def cyl(n,c,p,D,h,r=(0,0,0)):part(n,'cylinder',c,p,[D,D,h],r)
def spun(n,c,p,R,h,b=0,inner=0,front=False):
 cyl(n,c,p,R*2,h,(90 if front else 0,0,0))
box('Studio','porcelain',(0,0,-2),(1400,1400,4))
box('Chassis','enamel',(0,0,37),(124,36,74),7)
box('UpperDeck','blue',(0,0,65.8),(124.2,36.2,20.4),6.4)
def rail(name,c,z,w,d,h,r):
 box(name,c,(0,0,z),(w-2*r,d,h))
 for side in [-1,1]:
  x=(w/2-r)*side
  box(name+'End'+str(side),c,(x+side*r/2,0,z),(r,d-2*r,h))
  for back in [-1,1]:
   cyl(name+'Corner'+str(side)+'_'+str(back),c,(x,back*(d/2-r),z),2*r,h)
rail('UpperInlay','edge',56.7,124.5,36.5,1.8,7)
rail('DeckSeam','graphite',55.45,124.2,36.2,.7,7)
rail('BaseRail','edge',3,123,35.6,5.8,7)
rail('BaseSeam','graphite',6,124,36,.8,7)
# front grip
box('GripPad','rubber',(-45,-18.2,30.8),(22,6.8,47),3.35)
for i in range(10):
 box('GripFlute%d'%i,'ridge',(-53.55+i*1.9,-21.55,31),(.85,1,40),.41)
# optical finder and rangefinder
def window(n,x,z,w,h):
 for label,matl,y,delta,t,b in [('Seat','shadow',-18,1,2.8,1.3),('Frame','edge',-19,0,3.6,1.7),('Reveal','graphite',-20.4,2.4,1.65,.8),('Glass','coating',-21,4.3,.85,.4),('Prism','optics',-21.4,6,.35,.16)]:
  box(n+label,matl,(x,y,z),(w-delta,t,h-delta),b)
window('Finder',37,66,25,14.6)
window('Meter',-32,66,14,11)
for i in range(4):box('MeterFin%d'%i,'ridge',(-35+i*2,-21.65,66),(.48,.3,5),.14)
for n,c,d,y in [('PilotRim','chrome',4,-18.3),('Pilot','ruby',3,-19.1)]:cyl(n,c,(16,y,66),d,1.6,(90,0,0))
# lens
X=5; Z=31.6
def lens(n,c,y,R,h,b=.2,I=0):
 if y>38:y+=4
 if n=='FocusSleeve':y+=2;h+=4
 spun(n,c,(X,-y,Z),R,h,b,I,True)
lens('FlangeSeal','shadow',18.3,27.9,2.3,.45)
lens('Bayonet','edge',20.7,27.3,3.5,.5)
lens('ChromeLip','chrome',22.55,26.6,.65)
lens('Barrel','graphite',25.65,25.6,6,.4)
lens('IndexBand','amber',26.6,25.75,.62)
lens('FocusSleeve','rubber',33.4,24.9,10.2,.5)
for i in range(112):
 a=2*m.pi*i/112
 box('FocusRib%03d'%i,'ridge',(X+24.95*m.cos(a),-35.4,Z+24.95*m.sin(a)),(.85,12.9,.76),.21,(0,-360*i/112,0))
lens('FocusBezel','edge',39.1,25,1.6,.3,20)
lens('FrontCell','graphite',40.35,23.4,2.1,.3,15)
lens('FilterThread','chrome',41.47,22,.38,.08,21.55)
lens('ThreadInset','graphite',41.7,21.5,.18)
lens('Retainer','shadow',41.58,20.5,.65,.12,15)
lens('RetainerEdge','ridge',41.96,16.3,.36,.07,15.4)
lens('GlassSeat','coating',41.3,15.3,2,.25)
part('Objective','sphere','optics',(X,-45.3,Z),(28,5,28))
lens('IrisEdge','coating',43.3,10,.32,.06,9.5)
part('Pupil','sphere','iris',(X,-47.3,Z),(18.9,2.1,18.9))
cyl('Alignment','ruby',(X,-22.5,Z+26),1.7,1,(90,0,0))
# Coated glass reflections
mat('glint','8CAFCB',.19,'matte')
mat('bloom','375771',.21,'matte')
part('SoftboxReflection','sphere','bloom',(X-4.2,-48.05,Z+4.25),(6,.26,2.45),(0,-33,0))
part('Specular','sphere','glint',(X-4.65,-48.19,Z+4.65),(3.6,.16,1.14),(0,-33,0))
part('Catchlight','sphere','glint',(X-1.6,-48.1,Z+6.35),(1.1,.25,.92))
box('FinderReflection','coating',(37,-21.59,68.8),(17,.09,1.15))
# controls
for n,c,z,R,h,b in [('ReleaseSeal','shadow',76,8.3,1,.2),('ReleaseCollar','chrome',77,7.7,1.6,.35),('ReleaseSocket','graphite',77.9,6.5,.6,.1),('Release','ruby',79.1,5.8,3.3,.8)]:
 spun(n,c,(-40,-3,z),R,h,b)
for n,c,z,R,h,b in [('DialGasket','shadow',76,11.9,1.2,.2),('DialBase','graphite',77,11.4,1.5,.3),('Dial','edge',80,10.8,5.4,.45),('DialCrown','chrome',82.8,9.9,.55,.16),('DialInset','edge',83.12,8.5,.32,.09)]:
 spun(n,c,(39,0,z),R,h,b)
for i in range(56):
 a=i*2*m.pi/56
 cyl('DialKnurl%d'%i,'chrome',(39+10.79*m.cos(a),10.79*m.sin(a),80),.71,4.35)
box('DialMark','graphite',(39,-6,83.31),(.8,4,.15),.07)
box('ShoeMount','graphite',(0,1,76),(20,17,1.4),.65)
for s in [-1,1]:
 box('ShoeRail'+str(s),'edge',(s*8,1,77.35),(4,16,1.7),.5)
cyl('Contact','amber',(0,1,76.8),3,.35)
def light(p,s,w,c):return dict(position=p,size=s,power=w,color='#'+c)
scene=dict(version=1,name='Midnight compact',generator='assembly',parameters={},materials=M,shapes=S,parts=P,camera=dict(eye=[-155,-310,148],target=[0,-4,36],span=158),lights=dict(key=light([-110,-160,210],123,142000,'fff6ee'),fill=light([145,-90,110],105,78000,'e2efff'),rim=light([45,100,165],90,125000,'ffffff')),exposure=.81)
json.dump(scene,open('first.json','w'),indent=2)
req=dict(base=int(sys.argv[1]),label='Camera',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio'))
subprocess.run(['./studio','replace',json.dumps(req,separators=(',',':'))],check=True)
