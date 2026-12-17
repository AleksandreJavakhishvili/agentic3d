import json, math, subprocess, sys, shutil
from pathlib import Path
scene=json.loads(Path('first.json').read_text())
helmet=scene['parts']['Helmet']
scene['materials']['Cobalt']=dict(scene['materials'][helmet['material']],color='#123DA9')
helmet['material']='Cobalt'
yaw=helmet['rotation'][2]
t=math.radians(yaw)
cx,cy,cz=helmet['position']
radius=scene['shapes'][helmet['asset']]['radius']
_,depth,height=helmet['dimensions']
flat=depth/2-radius
top=cz+height/2
def stripe(name,x,y,z,length,pitch):
    scene['parts'][name]=dict(shape='box',material='Porcelain',
        position=[cx+x*math.cos(t)-y*math.sin(t),cy+x*math.sin(t)+y*math.cos(t),z],
        rotation=[pitch,0,yaw],dimensions=[4,length,.24])
for side,x in [('Left',-6),('Right',6)]:
    stripe(side+'Stripe',x,0,top,flat*2+.04,0)
    for edge,sign in [('Front',-1),('Back',1)]:
        for i in range(15):
            angle=(i+.5)*4
            a=math.radians(angle)
            stripe(side+edge+'Stripe%02d'%i,x,sign*(flat+radius*math.sin(a)),
                   top-radius+radius*math.cos(a),2*radius*math.tan(math.radians(2))+.025,-sign*angle)
Path('revised.json').write_text(json.dumps(scene,indent=2))
request=dict(base=int(sys.argv[1]),label='Cobalt Rover',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio'))
result=subprocess.run(['./studio','replace',json.dumps(request,separators=(',',':'))],stdout=subprocess.PIPE)
if result.returncode:sys.exit(result.returncode)
print(result.stdout.decode())
folder=Path(json.loads(result.stdout)['manifest']).parent
for source,target in [('render.png','revised.png'),('model.glb','revised.glb')]:
    shutil.copyfile(folder/source,target)
