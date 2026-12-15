import { staticSag } from '../src/vehicle-art.js'
import { mkdir, writeFile } from 'node:fs/promises'
import { Matrix4 } from 'three'
import { evaluate } from '../src/scene.js'
import { rigidDefines } from '../src/portable/files.js'
import { offlineScript } from '../src/offline.js'
import { solara } from './solara.js'
import type { Axle } from './crash-sim.js'

// Rescale the miniature track model to a 2.6 metre wheelbase.
const frame = evaluate(solara())
const body = frame.scene.physics!.bodies.kart
if (body.type !== 'dynamic' || !body.vehicle) throw Error('Vehicle required')
const spec = body.vehicle
const unit =
  2.6 /
  (Math.max(...spec.wheels.map((w) => w.mount[1])) - Math.min(...spec.wheels.map((w) => w.mount[1])))
const wheels: Axle[] = spec.wheels.map((w) => ({
  x: w.mount[0] * unit,
  y: w.mount[1] * unit,
  radius: spec.radius * unit,
  steer: !!w.steer,
}))
const owner: Record<string, number> = {}
const [cx, cy] = frame.scene.parts!.kart.position
const origin = frame.model.objects[spec.wheels[0].visual!].matrix[14]
const sag = staticSag(body.mass, frame.scene.physics!.gravity[2], spec.wheels.length, spec.stiffness)
const keep = new Set<string>()
for (const [id, obj] of Object.entries(frame.model.objects)) {
  if (!obj.material.startsWith('auto_')) {
    delete frame.model.objects[id]
    continue
  }
  const wheel = spec.wheels.findIndex(
    (w) => w.visual === id || w.visual === frame.scene.parts![id].parent,
  )
  owner[id] = wheel
  const pivot = wheels[wheel]
  const matrix = new Matrix4()
    .makeScale(unit, unit, unit)
    .multiply(new Matrix4().makeTranslation(-cx, -cy, -origin))
    .multiply(new Matrix4().fromArray(obj.matrix))
  matrix.elements[12] -= pivot?.x ?? 0
  matrix.elements[13] -= pivot?.y ?? 0
  if (!pivot) matrix.elements[14] -= sag * unit + 0.275
  obj.matrix = matrix.elements
  keep.add(obj.mesh)
}
for (const id of Object.keys(frame.model.meshes)) if (!keep.has(id)) delete frame.model.meshes[id]
const data = JSON.stringify({ frame, wheels, owner }).replaceAll('<', '\\u003c')
const script = await offlineScript(
  new URL('./crash-player.ts', import.meta.url),
  await rigidDefines(false),
)
const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,"><title>Range 72 • Solara</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#142331;color:white;font:700 12px Arial,sans-serif;overflow:hidden;user-select:none}canvas{display:block;touch-action:none}
header,footer,aside{position:fixed;display:flex;align-items:center;gap:6px}header{inset:0 0 auto;padding:24px 3vw 54px;background:linear-gradient(#0c182ac9,transparent);justify-content:space-between;pointer-events:none}
strong{font:italic 1000 clamp(18px,3vw,38px) Arial;letter-spacing:-.06em}em{color:#ff772e}
button,aside{color:white;background:#101a26df;border:1px solid #ffffff35;border-radius:7px;padding:12px;font:inherit;cursor:pointer;touch-action:none}
button:hover,button.active{background:#ff6724;color:#111821}button{pointer-events:auto}footer{bottom:20px;right:3vw;flex-wrap:wrap;justify-content:end}
aside{left:3vw;bottom:20px;padding:15px 22px;gap:24px;pointer-events:none}small{display:block;letter-spacing:.14em;font-size:10px;color:#c0cfde}
b{font:italic 900 32px Arial;font-variant-numeric:tabular-nums}#mode{color:#ff944d}nav{display:flex;gap:4px}
#hint{position:fixed;left:50%;transform:translateX(-50%);bottom:106px;white-space:nowrap;background:#0c1524dd;padding:10px 16px;border-radius:30px}#pad{display:none}
@media(max-width:850px){aside{bottom:76px;gap:14px;padding:10px}b{font-size:21px}button{padding:9px}#hint{display:none}header{flex-wrap:wrap}footer{bottom:16px}}
@media(pointer:coarse){#pad{position:fixed;left:3vw;bottom:14px;display:flex;gap:3px}#pad button{padding:14px}footer{bottom:136px;left:3vw;right:auto}}
#legend{position:fixed;top:15%;left:3vw;border-radius:8px;background:#101a26ed;padding:12px;line-height:1.8}
#legend span{display:block;color:#cfdae3}
@media(max-width:980px){footer{bottom:106px}#hint{bottom:158px}}
</style>
<header><strong>RANGE <em>72</em></strong><nav><button data-lane="0">1 / Wall</button><button data-lane="1">2 / Blocks</button><button data-lane="2">3 / Post</button></nav><span id="mode">LOADING</span></header>
<div id="hint">W / S &nbsp; Drive &nbsp; · &nbsp; A / D &nbsp; Steer &nbsp; · &nbsp; Space &nbsp; Brake &nbsp; · &nbsp; Drag to orbit</div>
<aside><div><small>KM/H</small><b id="speed">0</b></div><div><small>IMPACT KM/H</small><b id="hit">—</b></div><div><small id="region">CRUSH CM</small><b id="crush">0</b></div><div><small>WORK kJ</small><b id="work">0</b></div></aside>
<div id="legend" hidden>HOOD · <span id="failed" style="display:inline;color:#ff667b">0</span> FAILED LINKS<span style="color:#26ddff">Compression</span><span style="color:#ffdd44">Tension</span><span style="color:#ff667b">Broken</span><span>P · Pause</span></div>
<footer><button id="structure">B · Structure</button><button id="slow">T · Slow</button><button id="view">C · Camera</button><button id="watch">V · Replay</button><button id="reset">R · Reset</button></footer>
<div id="pad"><button data-key="a">◀</button><button data-key="d">▶</button><button data-key="s">REV</button><button data-key=" ">Brake</button><button data-key="w">GO</button></div>
<script id="data" type="application/json">${data}</script><script>${script}</script></html>`
await mkdir('../Crash', { recursive: true })
await writeFile('../Crash/index.html', page)
