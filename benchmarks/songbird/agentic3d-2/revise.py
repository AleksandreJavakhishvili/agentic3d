import json,math,sys,subprocess,shutil
from pathlib import Path
scene=json.loads(Path('first.json').read_text())
parts=scene['parts']
for finish,color in [('cherry','920F2C'),('shadow','590B20'),('ruby','AB1836'),('garnet','7C0B25')]:
 scene['materials'][finish]={**scene['materials']['lagoon'],'color':'#'+color}
for side in ['near','far']:
 for name,finish in zip(['wingBase','mantle','primary0','primary1','primary2'],['shadow','cherry','garnet','cherry','ruby']):
  parts[side+name]['material']=finish
# Shallow ivory caps on the leading curve of the visible cover
for i,(x,z) in enumerate([(-11,40),(-5.5,37),(0.7,36.3)]):
 a=math.radians(12)
 u=(x+2)*math.cos(a)-(z-46)*math.sin(a)
 v=(x+2)*math.sin(a)+(z-46)*math.cos(a)
 y=-33+.035*(x+2)-7.5*math.sqrt(1-(u/18)**2-(v/14.5)**2)
 parts['nearIvoryDot'+str(i+1)]=dict(shape='sphere',material='ivory',position=[x,y-.12,z],dimensions=[3.55,1.9,3.55],rotation=[-(z-46)*2,0,(x+2)*1.55])
Path('revised.json').write_text(json.dumps(scene,indent=2))
request=dict(base=int(sys.argv[1]),label='Cherry wings',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='smooth'))
out=json.loads(subprocess.check_output(['./studio','replace',json.dumps(request)]))
print(out)
d=Path(out['manifest']).parent
for src,dst in [('render.png','revised.png'),('model.glb','revised.glb')]:shutil.copyfile(d/src,dst)
