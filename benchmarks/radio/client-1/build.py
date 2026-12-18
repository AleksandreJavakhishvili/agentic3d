from author import assembly,finish,part,save
import math as m, json,sys,shutil
from pathlib import Path
def light(p,size,power,c):
    return dict(position=p,size=size,power=power,color=c)
s=assembly('Lagoon portable receiver',camera=dict(eye=[285,-620,270],target=[0,0,92],span=306),
 lights=dict(key=light([-200,-270,390],260,445000,'#fff7ec'),
 fill=light([320,-125,210],220,245000,'#effaff'),
 rim=light([0,180,350],170,390000,'#fff9ee')),exposure=.89)
for name,c,r in [('jade','#339580',.295),('edge','#11554d',.28),('chrome','#e1e9ed',.16),('satin','#c3cece',.33),('champagne','#efd299',.26),('graphite','#233639',.3)]:
    finish(s,name,c,r)
for name,c,r in [('floor','#fffef9',.75),('rubber','#152425',.6),('mesh','#0c1a1c',.58),('dial','#081e24',.15),('scale','#fff0ca',.3),('vermilion','#ff3820',.2)]:
    finish(s,name,c,r,'matte')
def box(n,mat,p,d,r=0,rot=[0,0,0]):
    sh=dict(kind='roundedBox',size=d,radius=r,segments=8) if r else 'box'
    part(s,n,sh,mat,p,d,rotation=rot)
def disk(n,mat,x,y,z,d,h,up=False):
    part(s,n,'cylinder',mat,[x,y,z],[d,d,h],rotation=[0 if up else 90,0,0])
def ring(n,mat,x,y,z,R,w,t):
    profile=[[0,-t/2],[R-.8,-t/2],[R,0],[R-.8,t/2],[R-w,t/2],[R-w-.3,-t*.15],[0,-t*.15]]
    part(s,n,dict(kind='lathe',profile=profile,segments=112),mat,[x,y,z],[2*R,2*R,t],rotation=[90,0,0])
box('seamless_floor','floor',[0,0,-2],[3000,3000,4])
box('enamel_cabinet','jade',[0,0,78],[236,84,142],20)
for i,x in enumerate([-82,82]):
    box(f'skid_{i}','rubber',[x,0,4],[32,53,8],3.9)
    disk(f'footing_{i}','edge',x,0,149,23,2,True)
    disk(f'escutcheon_{i}','chrome',x,0,151,21,3,True)
    disk(f'upright_{i}','chrome',x,0,164,12,25,True)
    disk(f'ferrule_{i}','champagne',x,0,175,16,3,True)
box('carry_grip','jade',[0,0,183],[192,24,16],7.9)
# Concentric grille surround
X,Z=-45,78
disk('speaker_seal','edge',X,-42,Z,122,4)
disk('speaker_flange','chrome',X,-44,Z,119,4)
disk('speaker_reveal','graphite',X,-46,Z,113,2)
disk('slotted_baffle','satin',X,-47,Z,108,2.5)
ring('rolled_lip','chrome',X,-46,Z,59.5,3.5,4)
ring('fine_inlay','champagne',X,-48,Z,55,1.7,1.8)
for j in range(-10,11):
    z=j*4.65
    reach=m.sqrt(50**2-z*z)
    spans=[(-reach,reach)] if reach<24 else [(-reach,-16),(-13,13),(16,reach)]
    for k,(a,b) in enumerate(spans):
        box(f'vent_{j+10:02}_{k}','mesh',[X+(a+b)/2,-47.4,Z+z],[b-a,2.45,2.55],1.21)
# Analog scale
D=58
box('receiver_gasket','edge',[D,-42,106],[93,9,41],4.4)
box('receiver_frame','chrome',[D,-44,106],[91,9,39],4.4)
box('receiver_liner','graphite',[D,-46,106],[86,7,34],3.4)
box('smoked_scale','dial',[D,-48,106],[82,4,30],1.95)
for j in range(-18,19):
    h=8 if j%6==0 else 5 if j%3==0 else 3
    box(f'frequency_{j+18}','scale',[D+j*2,-50,106+h/2],[.85 if h==8 else .55,.5,h])
    if j%3==0:
        box(f'band_{j+18}','champagne',[D+j*2,-50,100],[1,.5,2.5])
box('baseline','champagne',[D,-50,104],[74,.6,.7])
box('pointer','vermilion',[67,-50.5,106],[1.7,1.2,26],.4)
for label,x in [('volume',34),('tuning',81)]:
    z=55
    disk(label+'_seal','edge',x,-42,z,39,3)
    disk(label+'_mount','chrome',x,-44,z,36,3)
    disk(label+'_shadow','graphite',x,-46,z,32,3)
    disk(label+'_barrel','satin',x,-53,z,27,14)
    for j in range(36):
        a=m.tau*j/36
        disk(f'{label}_flute_{j}','chrome',x+13.5*m.cos(a),-53,z+13.5*m.sin(a),1.45,12)
    disk(label+'_rim','chrome',x,-60,z,28,2)
    disk(label+'_face','satin',x,-61,z,24,1.5)
    angle=-38 if label=='volume' else 26
    a=m.radians(angle)
    box(label+'_index','graphite',[x+9*m.sin(a),-61.8,z+9*m.cos(a)],[1.4,.6,5],0,[0,angle,0])
base=int(sys.argv[1]) if len(sys.argv)>1 else 1
Path('first.json').write_text(json.dumps(s,indent=2))
receipt=save(s,base,cli='./studio',width=512,height=512,samples=32,sampler='paired',denoise='studio')
print(receipt)
folder=Path(receipt['manifest']).parent
for source,target in [('render.png','first.png'),('model.glb','first.glb')]:
    shutil.copyfile(folder/source,target)
