import json, subprocess, sys
from pathlib import Path
from shutil import copyfile
original=Path('first.json').read_text()
scene=json.loads(original)
scene['materials']['warm_ivory_enamel']=dict(kind='metal',color='#fff0cc',roughness=.27)
parts=scene['parts']
parts['carry_grip']['material']='warm_ivory_enamel'
scene['shapes']['button_form']=dict(kind='roundedBox',size=[22,10,9],radius=3.5,segments=12)
for side,x in [('left',56),('right',84)]:
    parts['button_'+side]=dict(shape='procedural',asset='shapes.button_form',material='warm_ivory_enamel',position=[x,-49,91],dimensions=[22,10,9])
Path('revised.json').write_text(json.dumps(scene,indent=2))
check=json.loads(Path('revised.json').read_text())
for side in ('left','right'):
    del check['parts']['button_'+side]
del check['shapes']['button_form'],check['materials']['warm_ivory_enamel']
check['parts']['carry_grip']['material']='jade'
assert check==json.loads(original)
payload=dict(base=int(sys.argv[1]) if len(sys.argv)>1 else 3,label='Radio',scene=scene,select=[],deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio'))
receipt=json.loads(subprocess.check_output(['./studio','replace','-'],input=json.dumps(payload),text=True))
print(receipt)
folder=Path(receipt['manifest']).parent
copyfile(folder/'render.png','revised.png')
copyfile(folder/'model.glb','revised.glb')
