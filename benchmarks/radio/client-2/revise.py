import json, shutil, sys
from pathlib import Path
from copy import deepcopy
from author import finish, part, save

original = json.loads(Path('first.json').read_text())
scene = deepcopy(original)
ivory = finish(scene, 'ivory_enamel', '#ffebc5', .29, 'metal')
scene['parts']['grip']['material'] = ivory
buttons = []
for side,x in [('left',55),('right',81)]:
    size = [21,10,8.5]
    buttons.append(part(scene, 'preset_'+side, dict(kind='roundedBox',size=size,radius=3,segments=8),
                        ivory, [x,-46,94], size))
check = deepcopy(scene)
for button in buttons:
    del check['parts'][button]
    del check['shapes'][button]
del check['materials'][ivory]
check['parts']['grip']['material'] = 'jade'
assert check == original
Path('revised.json').write_text(json.dumps(scene,indent=2))
receipt = save(scene, int(sys.argv[1]) if len(sys.argv)>1 else 3, cli='./studio',
               width=512,height=512,samples=32,sampler='paired',denoise='studio',backend='cpu')
print(receipt)
folder = Path(receipt['manifest']).parent
for source,target in [('render.png','revised.png'),('model.glb','revised.glb')]:
    shutil.copyfile(folder/source,target)
    assert Path(target).read_bytes() == (folder/source).read_bytes()
