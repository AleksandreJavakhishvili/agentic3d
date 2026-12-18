import math,json,subprocess,sys
from math import sin,cos,pi
mats={}
def finish(name,color,r,kind='metal'):
    mats[name]=dict(kind=kind,color='#'+color,roughness=r)
finish('Midnight','16335A',.245)
finish('Ink','09172C',.32)
finish('Nickel','CBD2D7',.28)
finish('Chrome','F2F5FA',.145)
finish('Titanium','616C79',.27)
finish('Carbon','171E28',.285)
finish('Graphite','303B49',.245)
finish('Velvet','060913',.42,'matte')
finish('Coating','236188',.12)
finish('Optic','102E4C',.09)
finish('Iris','060F21',.07)
finish('Ruby','EF201B',.205,'matte')
finish('Amber','FF642E',.24,'matte')
finish('Studio','E9E7E2',.78,'matte')
parts={}
shapes={}
def add(n,s,m,p,d,r=(0,0,0),**kw):
    parts[n]=dict(shape=s,material=m,position=p,dimensions=d,rotation=r,**kw)
def box(n,m,p,d,b=0,r=(0,0,0)):
    if b<.1:return add(n,'box',m,p,d,r)
    shapes[n]=dict(kind='roundedBox',size=d,radius=b,segments=8)
    add(n,'procedural',m,p,d,r,asset=n)
def cyl(n,m,p,w,h,r=(0,0,0)):
    add(n,'cylinder',m,p,(w,w,h),r)
def oval(n,m,p,d):add(n,'sphere',m,p,d)
def turn(n,m,x,y,z,profile,front=False):
    a=max(t[0] for t in profile)
    h=max(t[1] for t in profile)-min(t[1] for t in profile)
    shapes[n]=dict(kind='lathe',profile=profile,segments=112)
    add(n,'procedural',m,(x,y,z),(2*a,2*a,h),(90 if front else 0,0,0),asset=n)
def band(n,m,z,w,d,h,b):
    box(n+'Core',m,(0,0,z),(w-2*b,d,h))
    for i in [-1,1]:
        x=i*(w/2-b)
        box(n+'Side'+str(i),m,(x+i*b/2,0,z),(b,d-2*b,h))
        for j in [-1,1]:cyl(n+'Curve'+str(i)+str(j),m,(x,j*(d/2-b),z),2*b,h)
box('EnamelBody','Midnight',(0,0,38),(124,40,76),10)
band('BaseRail','Nickel',4,121,37,2.1,8.5)
band('BaseGasket','Ink',5.26,121,37,.46,8.5)
band('CoverSeam','Ink',54.7,124.3,40.3,.65,10.15)
band('ShoulderTrim','Nickel',55.9,124.9,40.9,1.8,10.45)
band('TrimEdge','Chrome',56.86,124.8,40.8,.18,10.4)
# Lens assembly, distances measured forward from chassis centre
X,Z=5,32
face=(90,0,0)
def lens(n,m,t,w,h):cyl(n,m,(X,-t,Z),w,h,face)
def bezel(n,m,t,a,b,h,c):
    turn(n,m,X,-t,Z,[(0,0),(a,0),(a,h-c),(a-c,h),(0,h)],True)
lens('MountSeal','Ink',20.35,59,2)
bezel('MountFlange','Nickel',22,29,23,3,.55)
lens('Helicoid','Carbon',25,53,5)
bezel('BrightBayonet','Chrome',26.8,27,24,1,.22)
lens('ApertureBand','Graphite',29.3,50.5,4.6)
bezel('ApertureEdge','Nickel',31.4,25.65,23,1,.2)
lens('FocusGrip','Carbon',36.3,50,9)
for k in range(112):
    a=k*2*pi/112
    box('FocusRib%03d'%k,'Graphite',(X+25*cos(a),-36.3,Z+25*sin(a)),(.83,7.8,.67),.25,(0,-math.degrees(a),0))
bezel('FocusLip','Titanium',40.65,25.2,22,1,.22)
lens('FrontCell','Carbon',41.75,47.6,2)
bezel('FilterRim','Nickel',43.6,24.2,20.9,3.7,.48)
bezel('FilterHighlight','Chrome',45.4,23.5,22.95,.28,.07)
bezel('NameRing','Carbon',44.65,21.3,15.7,3.35,.38)
bezel('InnerWire','Titanium',46.32,16.6,16.25,.25,.07)
for k in range(4):bezel('LightTrap%d'%k,'Velvet' if k%2==0 else 'Graphite',46.63+.28*k,15.95-.84*k,14.95-.84*k,.88,.13)
oval('CoatedGlass','Coating',(X,-46.4,Z),(26.6,7.2,26.6))
oval('Objective','Optic',(X,-47.4,Z),(22,6.5,22))
oval('EntrancePupil','Iris',(X,-48.9,Z),(14,4.2,14))
for k in range(-6,7):
    a=k*pi/24
    box('StopMark%02d'%(k+6),'Amber' if not k else 'Nickel',(X+25.26*sin(a),-29.4,Z+25.26*cos(a)),(.56,2.6 if k%3==0 else 1.3,.14),.055,(0,math.degrees(a),0))
cyl('AlignmentDot','Ruby',(X,-46.34,Z+19),1.65,.23,face)
# Reflected studio softbox on the curved coated element
add('LensCatchlight','sphere','Chrome',(X-4.5,-49.98,Z+5.1),(3.45,.46,1.32),(12,-31,0))
oval('LensGlint','Nickel',(X-2.25,-49.99,Z+6.25),(.85,.42,.78))
# Finder and metering windows
def window(n,x,z,w,h):
    for tag,m,t,delta,depth,b in [('Seal','Ink',19.7,1,3.6,1.7),('Bezel','Nickel',20.55,0,3.8,1.8),('Mask','Carbon',21.6,-2.15,2.35,1.15),('Lens','Coating',22.12,-4.2,1.65,.8),('Tunnel','Optic',22.45,-5.65,1.2,.58)]:
        box(n+tag,m,(x,-t,z),(w+delta,depth,h+delta),b)
window('Finder',38,65,25,13.5)
box('FinderReflection','Coating',(34.3,-23.07,66.75),(9,.12,.55))
window('Rangefinder',-18,65,14,10.5)
for n,t,w,m in [('Seat',20,8,'Ink'),('Ferrule',21,7.35,'Nickel'),('Surround',21.6,5.8,'Carbon'),('Sensor',22,4.3,'Coating')]:
    cyl('Meter'+n,m,(-34,-t,65),w,1.5,face)
for k in range(5):
    box('GripFlute%d'%k,'Ink',(-49+3.6*k,-19.52,30),(2.25,2.65,37-abs(k-2)*1.9),1.1)
# machined controls
for n,m,z,w,h in [('Socket','Ink',76,17,1.6),('Collar','Nickel',77.25,16,1.9),('Gasket','Carbon',78.23,13.7,.6)]:
    cyl('Release'+n,m,(-37,-3,z),w,h)
turn('VermilionRelease','Ruby',-37,-3,79.6,[(0,0),(6.1,0),(6.1,2),(5.8,2.55),(5,2.85),(0,3)])
cyl('DialSeat','Ink',(36,0,76),24,2)
cyl('DialSpacer','Titanium',(36,0,77.6),20.6,1.4)
turn('Winder','Nickel',36,0,81,[(0,0),(11.1,0),(11.8,.65),(11.8,5.45),(11.1,6.15),(0,6.15)])
for k in range(64):
    a=k*2*pi/64
    cyl('DialKnurl%02d'%k,'Nickel',(36+11.77*cos(a),11.77*sin(a),81),.72,4.67)
cyl('DialInset','Titanium',(36,0,84.1),17,.2)
cyl('DialCap','Nickel',(36,0,84.24),16.35,.28)
box('DialIndex','Ink',(36,-6,84.42),(.8,3.6,.14),.065)
cyl('DialPointer','Amber',(36,-14,75.84),1.65,.46)
for s in [-1,1]:
    for n,m,x,w,h in [('Anchor','Ink',62,10,1.7),('Boss','Nickel',63.5,8,2.5),('Post','Titanium',65.8,4.6,2.5),('Cap','Nickel',67,7,1.7)]:
        cyl('Strap'+n+str(s),m,(s*x,0,47),w,h,(0,90,0))
box('Floor','Studio',(0,0,1.94),(1600,1600,2))
scene=dict(version=1,name='Nocturne',generator='assembly',parameters={},materials=mats,shapes=shapes,parts=parts,camera=dict(eye=[158,-350,158],target=[0,-6,39],span=157),lights={
'key':dict(position=[-105,-155,210],size=118,power=149000,color='#fff6ec'),
'fill':dict(position=[170,-85,100],size=105,power=62000,color='#e2edff'),
'strip':dict(position=[-60,-190,97],size=35,power=23500,color='#ecf8ff'),
'rim':dict(position=[30,105,190],size=90,power=131000,color='#fffaff')},exposure=.76)
json.dump(scene,open('first.json','w'),indent=2)
subprocess.run(['./studio','replace',json.dumps(dict(base=int(sys.argv[1]),label='Camera',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio')),separators=(',',':'))],check=True)
