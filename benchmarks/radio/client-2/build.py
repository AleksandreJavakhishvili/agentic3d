import math,sys,json,shutil
from pathlib import Path
from author import assembly,part,finish,save
def light(p,w,power,c):
    return dict(position=p,size=w,power=power,color=c)
s=assembly('Lagoon',camera=dict(eye=[318,-690,312],target=[0,0,101],span=338),
 lights=dict(key=light([-260,-380,520],330,910000,'#fff6e9'),
 fill=light([400,-220,260],270,410000,'#e2f1ff'),
 rim=light([40,225,440],225,690000,'#fffdf1')),exposure=.87)
def mat(n,c,r=.25,k='metal'):
    finish(s,n,c,r,k)
mat('jade','#319582',.29)
mat('deep','#10483f',.32)
mat('chrome','#e2edf0',.15)
mat('satin','#c6d1d2',.32)
mat('pearl','#e0e1d9',.34)
mat('steel','#65787b',.27)
mat('cloth','#101e22',.75,'matte')
mat('glass','#0d222b',.16)
mat('ivory','#ffebbb',.32,'matte')
mat('vermillion','#ff3821',.25,'matte')
mat('rubber','#203233',.6,'matte')
mat('paper','#fafaf6',.84,'matte')
def box(n,m,p,d,r=0,rot=None):
    shape=dict(kind='roundedBox',size=d,radius=r,segments=8) if r else 'box'
    part(s,n,shape,m,list(p),list(d),**({'rotation':rot} if rot else {}))
def cyl(n,m,p,d,h,front=False):
    part(s,n,'cylinder',m,list(p),[d,d,h],rotation=[90 if front else 0,0,0])
def disc(n,m,x,z,y,d,h):
    cyl(n,m,(x,-y,z),d,h,True)
def turn(n,m,x,z,y,profile):
    a,b=zip(*profile)
    D=2*max(a)
    part(s,n,dict(kind='lathe',profile=profile,segments=128),m,[x,-y,z],[D,D,max(b)-min(b)],rotation=[90,0,0])
box('sweep','paper',(0,0,-2),(4000,4000,4))
box('cabinet','jade',(0,0,91),(262,86,166),21)
for sign,side in [(-1,'left'),(1,'right')]:
    box(side+'_shoe','rubber',(sign*93,0,5),(36,55,10),4)
    x=sign*88
    for name,m,d,z,h in [('gasket','deep',24,174,2),('flange','chrome',22,176,3),('pillar','chrome',12,190,28),('cap','satin',17,202,4)]:
        cyl(side+'_'+name,m,(x,0,z),d,h)
box('grip','jade',(0,0,211),(204,23,18),8.8)
# Speaker trim and recessed louvres
X,Z=-54,91
scale=.938
disc('surround','deep',X,Z,43,142*scale,6)
disc('basket','steel',X,Z,46,138*scale,4)
disc('acoustic_mesh','cloth',X,Z,48,130*scale,2)
turn('rolled_rim','chrome',X,Z,48,[[r*scale,h] for r,h in [[0,-3],[68,-3],[69,-2],[69,0],[68.6,1.5],[67.5,2.6],[65.5,3],[64,2.5],[63,1.5],[63,-1],[0,-1]]])
for i in range(-14,15):
    dz=i*4.28*scale
    w=2*math.sqrt((64*scale)**2-dz**2)
    box('louvre_%02d'%(i+15),'satin',(X,-49.45,Z+dz),(w,2.9,2.77),1.35)
# Two scales under a raised metal bezel
x,z=68,125
for n,m,y,w,h,t,r in [('dial_seal','deep',42,114,46,8,3.9),('dial_frame','chrome',45,112,44,8,3.99),('dial_reveal','steel',48,107,39,4,1.95),('dial_face','glass',49,104,36,3,1.45)]:
    box(n,m,(x,-y,z),(w,t,h),r)
for i in range(41):
    u=x+(i-20)*2.28
    major=i%5==0
    h=8 if major else 5 if i%2==0 else 3.2
    box('scale_%02d'%i,'ivory' if major else 'satin',(u,-50.66,z+2+h/2),(.84 if major else .46,.46,h))
    if i%2==0:
        h=5 if i%10==0 else 2.4
        box('band_%02d'%i,'satin',(u,-50.66,z-3-h/2),(.62,.46,h))
box('dial_rail','ivory',(x,-50.65,z),(94,.4,.5))
box('pointer','vermillion',(79,-51,z),(1.85,1.2,31),.5)
box('pointer_head','vermillion',(79,-51,z-13),(5,1.4,4),.55)
for n,x in [('volume',39),('tuner',96)]:
    z=61
    disc(n+'_seal','deep',x,z,43,49,5)
    disc(n+'_flange','chrome',x,z,46,46,3)
    disc(n+'_recess','cloth',x,z,48,42,2)
    disc(n+'_barrel','steel',x,z,55,37,14)
    for i in range(48):
        a=i*math.tau/48
        disc(n+'_rib_%02d'%i,'chrome',x+18.38*math.cos(a),z+18.38*math.sin(a),55.7,1.96,12.7)
    turn(n+'_bevel','chrome',x,z,62,[[0,-1],[19.25,-1],[19.25,0],[18.8,1],[17.6,2],[16,2.3],[0,2.3]])
    disc(n+'_face','pearl',x,z,64.4,31,1)
    box(n+'_index','glass',(x,-65,z+11),(1.55,.45,6),.2)
Path('first.json').write_text(json.dumps(s,indent=2))
receipt=save(s,int(sys.argv[1]),cli="./studio",width=512,height=512,samples=32,sampler="paired",denoise="studio",backend="cpu")
print(receipt,flush=True)
folder=Path(receipt['manifest']).parent
for src,dst in [('render.png','first.png'),('model.glb','first.glb')]:
    shutil.copyfile(folder/src,dst)
