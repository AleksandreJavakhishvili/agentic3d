import json, math, subprocess, sys, shutil
from pathlib import Path
scene=json.loads(Path('first.json').read_text())
materials=scene['materials']
parts=scene['parts']
for name,color in [('Cherry','97112D'),('CherryLight','B91B37'),('CherryShade','580D22'),('CherryDetail','DB3D50')]:
    materials[name]={**materials['Lagoon'],'color':'#'+color}
finish={'Wing':'Cherry','WingShadow':'CherryShade','Shoulder':'CherryLight',
        'Flight0':'CherryLight','Flight1':'Cherry','Flight2':'CherryLight',
        'Mark0':'CherryDetail','Mark1':'CherryDetail','Mark2':'CherryDetail'}
for side in ('Port','Starboard'):
    for name,material in finish.items():
        parts[side+name]['material']=material
for i,(x,z) in enumerate([(-9,36.8),(-3,33.9),(3.5,34.1)],1):
    depth=6.5*math.sqrt(1-(x/17)**2-((z-42)/15.5)**2)
    a,b,c=x/17**2,-depth/6.5**2,(z-42)/15.5**2
    tilt=math.degrees(math.atan2(-b,c))
    yaw=math.degrees(math.atan2(a,math.hypot(b,c)))
    parts['PortCreamInlay'+str(i)]=dict(shape='sphere',material='Porcelain',
        dimensions=[3.65,3.65,.85],position=[x,-28-depth,z],rotation=[tilt,yaw,0])
Path('revised.json').write_text(json.dumps(scene,indent=2))
request=dict(base=int(sys.argv[1]),label='Bird',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='smooth'))
result=json.loads(subprocess.check_output(['./studio','replace',json.dumps(request)]))
print(result)
folder=Path(result['manifest']).parent
for src,dst in [('render.png','revised.png'),('model.glb','revised.glb')]:
    shutil.copyfile(folder/src,dst)
