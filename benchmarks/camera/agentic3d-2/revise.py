import json, subprocess, sys, copy, shutil
from pathlib import Path
original=json.loads(Path('first.json').read_text())
scene=copy.deepcopy(original)
scene['materials']['brushedGold']={'kind':'metal','color':'#E0AC56','roughness':0.37}
scene['parts']['UpperDeck']['material']='brushedGold'
for name,z in [('Upper',48),('Lower',41)]:
    scene['parts']['GoldRivet'+name]=dict(shape='sphere',material='brushedGold',position=[51,-18,z],dimensions=[3.5,1.9,3.5],rotation=[0,0,0])
check=copy.deepcopy(scene)
for n in ('Upper','Lower'):
    del check['parts']['GoldRivet'+n]
del check['materials']['brushedGold']
check['parts']['UpperDeck']['material']='blue'
assert check==original
Path('revised.json').write_text(json.dumps(scene,indent=2))
request=dict(base=int(sys.argv[1]),label='Camera Gold',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio'))
result=json.loads(subprocess.check_output(['./studio','replace',json.dumps(request,separators=(',',':'))]))
print(result)
folder=Path(result['manifest']).parent
for src,dst in [('render.png','revised.png'),('model.glb','revised.glb')]:
    shutil.copyfile(folder/src,dst)
