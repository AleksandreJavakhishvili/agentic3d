import json,subprocess,sys
with open('first.json') as source:
    scene=json.load(source)
parts=scene['parts']
shapes=scene['shapes']
scene['materials']['BrushedGold']=dict(kind='metal',color='#E8B55F',roughness=.34)
# Both rounded solids reach their original full cross section at the trim.
# Their inward-curving ends overlap inside the housing.
seam=55.9
radius=shapes['EnamelBody']['radius']
for name,lo,hi,mat in [('EnamelBody',0,seam+radius,'Midnight'),('TopPlate',seam-radius,76,'BrushedGold')]:
    size=[124,40,hi-lo]
    shapes[name]=dict(shapes['EnamelBody'],size=size)
    parts[name]=dict(parts['EnamelBody'],dimensions=size,position=[0,0,(lo+hi)/2],material=mat,asset=name)
for label,z in [('Lower',16),('Upper',24)]:
    parts['CornerRivet'+label]=dict(shape='sphere',material='BrushedGold',position=[49,-20,z],dimensions=[3.6,1.95,3.6],rotation=[0,0,0])
with open('revised.json','w') as output:
    json.dump(scene,output,indent=2)
request=dict(base=int(sys.argv[1]),label='Camera Gold',scene=scene,deliver=dict(width=512,height=512,samples=32,sampler='paired',denoise='studio'))
subprocess.run(['./studio','replace',json.dumps(request,separators=(',',':'))],check=True)
