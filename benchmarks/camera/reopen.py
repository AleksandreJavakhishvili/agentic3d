"""Inspect both saved scenes and measure reproduction from the saved project."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

if "--" in sys.argv:
    import bpy
    scene = bpy.context.scene
    assert scene.cycles.device == 'CPU' and scene.cycles.samples == 32
    scene.render.filepath = sys.argv[-1]
    bpy.ops.render.render(write_still=True)
else:
    here=Path(__file__).resolve()
    for directory in sys.argv[1:]:
        home = Path(directory).resolve()
        settings=[]
        for stage in ('first','revised'):
            with tempfile.TemporaryDirectory() as work:
                png = Path(work)/'output.png'
                output=subprocess.check_output([os.environ['BLENDER'],'-b','--factory-startup',
                    '--disable-autoexec',str(home/(stage+'.blend')),'--python-exit-code','1',
                    '--python',str(here.parents[1]/'songbird'/'reopen.py'),
                    '--python',str(here),'--',str(png)], text=True)
                row=json.loads(next(s[11:] for s in output.splitlines() if s.startswith('BIRD_CHECK ')))
                row.pop('meshes')
                settings.append(row)
                subprocess.run(['node','--input-type=module','-e', """
import {PNG} from 'pngjs'
import {readFileSync} from 'node:fs'
const [a,b] = process.argv.slice(1).map(path=>PNG.sync.read(readFileSync(path)))
if(a.width!==b.width || a.height!==b.height) throw Error('Size mismatch')
let sum=0
for(let i=0;i<a.data.length;i++) if(i%4!==3) sum+=(a.data[i]-b.data[i])**2
console.log(process.argv[2], 'RGB RMSE', Math.sqrt(sum/(a.width*a.height*3)))
""",str(png),str(home/(stage+'.png'))],check=True,cwd=here.parent)
        assert settings[0]==settings[1], 'Framing or lights changed'
