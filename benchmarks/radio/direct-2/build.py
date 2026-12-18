import json,math,sys,subprocess
from math import sin,cos,pi,sqrt
P,S,M={},{},{}
def mat(key,color,r=.25,kind='metal'):
    M[key]=dict(kind=kind,color='#'+color,roughness=r)
mat('jade','26957e',.27)
mat('edge','126054',.29)
mat('nickel','e6eceb',.18)
mat('satin','c5cecc',.32)
mat('shadow','172626',.45,'matte')
mat('glass','102527',.16)
mat('rubber','23302e',.65,'matte')
mat('ivory','fff4cb',.33,'matte')
mat('vermilion','ff3820',.23,'matte')
mat('floor','fffefa',.8,'matte')
def part(n,m,p,d,shape='box',rot=None,proc=None):
    a=P[n]=dict(shape=shape,material=m,position=p,dimensions=d)
    if rot:a['rotation']=rot
    if proc:
        k='form'+str(len(S))
        S[k]=proc
        a.update(shape='procedural',asset='shapes.'+k)
def box(n,m,p,d,r=0,rot=None):
    part(n,m,p,d,rot=rot,proc=dict(kind='roundedBox',size=d,radius=r,segments=12) if r else None)
def disc(n,m,x,y,z,r,t):
    part(n,m,[x,y,z],[2*r,2*r,t],'cylinder',[90,0,0])
def post(n,m,x,z,r,h):
    part(n,m,[x,0,z],[2*r,2*r,h],'cylinder')
box('studio_floor','floor',[0,0,-3],[3000,3000,6])
box('cabinet','jade',[0,0,92],[278,92,170],21)
for sign,side in [(-1,'left'),(1,'right')]:
    x=sign*99
    box(side+'_foot','rubber',[x,0,4],[33,59,8],3)
    box(side+'_shoe','edge',[x,0,7],[35,61,4],1.9)
    x=sign*74
    post(side+'_washer','edge',x,177.5,12,2)
    post(side+'_socket','nickel',x,180,11,4)
    post(side+'_pillar','nickel',x,196,6.7,29)
    post(side+'_ferrule','satin',x,209,9,4)
box('carry_grip','jade',[0,0,218],[176,25,17],8)
x,z=-57,92
for n,m,y,r,t in [('seal','edge',-46,71,3),('rim','nickel',-48,69.5,5),('step','satin',-50,67.5,3),('lip','nickel',-51,64,3),('mesh','shadow',-52,62,1.5)]:
    disc('speaker_'+n,m,x,y,z,r,t)
for i in range(-14,15):
    h=i*4.2
    w=2*sqrt(62.4**2-h*h)
    box('speaker_slat_%02d'%(i+15),'satin',[x,-53,z+h],[w,3.3,2.85],1.38)
for i in range(-6,7):
    v=9*i
    box('speaker_support_%02d'%(i+7),'edge',[x+v,-52.8,z],[1.4,.6,2*sqrt(61**2-v*v)])
# Scale the complete speaker about its acoustic axis, keeping depth.
for name,a in P.items():
    if name.startswith('speaker_'):
        a['position'][0]+=2
        a['position'][2]=92+(a['position'][2]-92)*.96
        d=a['dimensions']
        d[0]*=.96
        d[1 if a['shape']=='cylinder' else 2]*=.96
        if a['shape']=='procedural':
            S[a['asset'].split('.')[1]]['radius']=1.29
x,z=70,124
for n,m,y,w,h,t,r in [('gasket','edge',-46,106,51,5,2.4),('frame','nickel',-48,104,49,8,3.9),('recess','shadow',-51,98,43,4,1.9),('lens','glass',-52,95,40,3,1.45)]:
    box('dial_'+n,m,[x,y,z],[w,t,h],r)
for i in range(41):
    h=[9,4,5.5,4,4][i%5]
    box('scale_%02d'%i,'ivory',[x-42+i*2.1,-53.6,z+11-h/2],[.85 if i%5==0 else .48,.4,h])
    if i%5==0:disc('index_%02d'%i,'ivory',x-42+i*2.1,-53.6,z-9,1,.4)
box('dial_rail','satin',[x,-53.6,z-3],[85,.5,.8])
box('tuning_needle','vermilion',[x+11,-54,z],[1.9,.8,32],.38)
for x,n in [(43,'volume'),(97,'tuning')]:
    z=61
    for label,m,y,r,t in [('seat','edge',-46,22,3),('trim','nickel',-48,20.5,3),('gap','shadow',-50,18.8,3),('drum','satin',-58,17,15),('bezel','nickel',-65,17.5,2),('face','satin',-66,15.7,1.6)]:
        disc(n+'_'+label,m,x,y,z,r,t)
    for i in range(44):
        a=i*2*pi/44
        part(n+'_rib_%02d'%i,'nickel',[x+17*cos(a),-58,z+17*sin(a)],[1.75,1.75,13],'cylinder',[90,0,0])
    disc(n+'_turned_edge','nickel',x,-66.85,z,13.9,.55)
    disc(n+'_brushed_inlay','satin',x,-67.2,z,12.8,.65)
    a=-.52 if n=='volume' else .55
    box(n+'_indicator','shadow',[x+9*sin(a),-67.6,z+9*cos(a)],[1.65,.45,6],.2,[0,math.degrees(a),0])
scene=dict(version=1,name='Lagoon',generator='assembly',parameters={},materials=M,shapes=S,parts=P,
 camera=dict(eye=[330,-760,334],target=[0,0,108],span=350),
 lights=dict(key=dict(position=[-220,-320,475],size=290,power=680000,color='#fff8ed'),fill=dict(position=[340,-145,245],size=225,power=320000,color='#e4f3ff'),rim=dict(position=[-60,195,385],size=190,power=420000,color='#ffffff')),exposure=.94)
with open('first.json','w') as f:json.dump(scene,f,indent=2)
payload=dict(base=int(sys.argv[1]) if len(sys.argv)>1 else 1,label='Radio',scene=scene,select=[],deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio'))
receipt=subprocess.run(['./studio','replace','-'],input=json.dumps(payload),text=True,check=True,stdout=subprocess.PIPE)
print(receipt.stdout)
from pathlib import Path
from shutil import copyfile
folder=Path(json.loads(receipt.stdout)['manifest']).parent
copyfile(folder/'render.png','first.png')
copyfile(folder/'model.glb','first.glb')
