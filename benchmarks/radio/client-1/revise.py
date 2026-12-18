from author import finish,part,save
from pathlib import Path
import json,shutil,sys
original=json.loads(Path('first.json').read_text())
s=json.loads(Path('first.json').read_text())
finish(s,'warm_ivory','#fff0cf',s['materials']['jade']['roughness'],'metal')
s['parts']['carry_grip']['material']='warm_ivory'
for side,x in [('left',47),('right',69)]:
    d=[18,8,7.5]
    part(s,'button_'+side,dict(kind='roundedBox',size=d,radius=2.3,segments=8),'warm_ivory',[x,-45,79.5],d)
check=json.loads(json.dumps(s))
for side in ('left','right'):
    name='button_'+side
    del check['parts'][name],check['shapes'][name]
del check['materials']['warm_ivory']
check['parts']['carry_grip']['material']='jade'
assert check==original
receipt=save(s,int(sys.argv[1]) if len(sys.argv)>1 else 3,cli='./studio',width=512,height=512,samples=32,sampler='paired',denoise='studio')
print(receipt)
folder=Path(receipt['manifest']).parent
Path('revised.json').write_text(json.dumps(s,indent=2))
for source,target in [('render.png','revised.png'),('model.glb','revised.glb')]:
    shutil.copyfile(folder/source,target)
