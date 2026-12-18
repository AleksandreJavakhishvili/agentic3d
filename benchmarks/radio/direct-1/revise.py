import copy, json, shutil, subprocess, sys
from pathlib import Path

original = json.loads(Path("first.json").read_text())
scene = copy.deepcopy(original)
finish = "warm_ivory_enamel"
scene["materials"][finish] = dict(kind="matte", color="#FFEAC2", roughness=0.17)
scene["parts"]["carry_grip"]["material"] = finish

def key_part(name, x, y, size, radius, material):
    scene["shapes"][name] = dict(kind="roundedBox", size=size, radius=radius, segments=9)
    scene["parts"][name] = dict(shape="procedural", asset="shapes."+name,
        position=[x,y,-3.65], dimensions=size, material=material)

for side, x in [("left",55), ("right",79)]:
    key_part(side+"_button_seat", x, -44, [19.6,3.4,9.6], 1.65, "deep")
    key_part(side+"_button", x, -47, [18,7,8.2], 3.1, finish)

check = copy.deepcopy(scene)
check["parts"]["carry_grip"]["material"] = "jade"
for section in ("parts","shapes","materials"):
    for name in check[section].keys() - original[section].keys():
        del check[section][name]
assert check == original
Path("revised.json").write_text(json.dumps(scene,indent=2))
request = dict(base=int(sys.argv[1]) if len(sys.argv)>1 else 3, label="Radio",
    scene=scene, select=[], deliver=dict(width=512,height=512,samples=32,sampler="paired",denoise="studio"))
result = subprocess.run(["./studio","replace","-"], input=json.dumps(request),
    text=True, stdout=subprocess.PIPE, check=True)
print(result.stdout)
folder = Path(json.loads(result.stdout)["manifest"]).parent
for source, target in [("render.png","revised.png"),("model.glb","revised.glb")]:
    shutil.copyfile(folder/source,target)
    assert Path(target).read_bytes() == (folder/source).read_bytes()
