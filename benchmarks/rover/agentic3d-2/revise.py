import json,sys,subprocess,shutil
from pathlib import Path
original=json.loads(Path('first.json').read_text())
scene=json.loads(Path('first.json').read_text())
scene['materials']['cobalt']={**scene['materials']['coral'],'color':'#1245C0'}
helmet=scene['parts']['Helmet']
helmet['material']='cobalt'
# Sweep each stripe over the flat roof and both quarter-round shoulders.
from math import cos,sin,pi,radians
yaw=radians(helmet['rotation'][2])
cx,cy,cz=helmet['position']
def band(name,x,y,z,length,angle):
 d=[4.2,length,.48]
 scene['parts'][name]=dict(shape='box',material='porcelain',position=[cx+x*cos(yaw)-y*sin(yaw),cy+x*sin(yaw)+y*cos(yaw),cz+z],dimensions=d,rotation=[angle,0,helmet['rotation'][2]])
for label,x in [('Left',-20.5),('Right',-13.5)]:
 name='RoofStripe'+label
 band(name,x,0,31,24.04,0)
 for end,s in [('Front',-1),('Back',1)]:
  for i in range(16):
   a=(i+.5)*pi/32
   band(name+end+str(i),x,s*(12+17*sin(a)),14+17*cos(a),1.70,-s*(i+.5)*90/16)
original['parts']['Helmet']['material']='cobalt'
assert all(scene['parts'][k]==v for k,v in original['parts'].items())
assert all(scene[k]==v for k,v in original.items() if k not in ['parts','materials'])
assert all(scene['materials'][k]==v for k,v in original['materials'].items())
Path('revised.json').write_text(json.dumps(scene,indent=2))
req=dict(base=int(sys.argv[1]),label='Cobalt Rover',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio'))
result=json.loads(subprocess.check_output(['./studio','replace',json.dumps(req,separators=(',',':'))]))
print(result)
folder=Path(result['manifest']).parent
for f,ext in [('render.png','png'),('model.glb','glb')]:
 shutil.copyfile(folder/f,'revised.'+ext)
