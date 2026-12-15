import { mkdir, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { evaluate } from '../src/scene.js'
import { offlineScript } from '../src/offline.js'
import { ringsideModel } from './ringside-model.js'

const { scene, model } = evaluate(ringsideModel())
const script = await offlineScript(new URL('./ringside-viewer.ts', import.meta.url))
const data = gzipSync(JSON.stringify({ model, materials: scene.materials })).toString('base64')
const html = `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ringside · Face Off</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#03040a;color:#fff;font:600 11px Arial,sans-serif;letter-spacing:.16em;text-transform:uppercase;overflow:hidden}
main{position:absolute;inset:0;margin:auto;height:min(100%,82vw);background:#070913;touch-action:none}
canvas{display:block;width:100%;height:100%}
main:after{content:'';position:absolute;inset:0;background:radial-gradient(ellipse 75% 83% at center,transparent 47%,#020209a8),linear-gradient(transparent 70%,#03040a 94%);pointer-events:none}
header,footer{position:fixed;left:3.5%;right:3.5%;display:flex;align-items:center;gap:14px;text-shadow:0 1px 5px black}
header{top:4%;font:italic 1000 20px Arial,sans-serif;letter-spacing:-.04em}
i{display:inline-block;width:7px;height:18px;transform:skew(-18deg);background:#ff3246;box-shadow:9px 0 white,18px 0 #398bff;margin-right:12px}
footer{bottom:4%;font-size:10px;color:#ccd0db}
span{margin-right:auto}
button{cursor:pointer;background:#07091580;border:1px solid #fff5;border-radius:50%;width:42px;height:42px;color:white;display:grid;place-items:center}
button:hover,button:focus-visible{background:#fff3;border-color:white}
svg{width:18px;height:18px;fill:currentColor}
@media(max-aspect-ratio: 7/5){main:after{background:linear-gradient(#03040a,transparent 19%,transparent 62%,#03040a 78%)}}
@media(max-width:540px){footer{font-size:9px;letter-spacing:.1em;gap:8px}header{font-size:17px}}
</style>
<main><canvas role="img" aria-label="Two boxers face off under the arena lights. Move the pointer or use arrow keys to orbit. Home resets the view and Space toggles motion."></canvas></main>
<header><i></i>Ringside</header>
<footer><span>Move or use arrows to look around</span>
<button id="reset" aria-label="Center camera" title="Center camera (Home)"><svg viewBox="0 0 24 24" fill="none"><path d="M2 12a10 10 0 1 0 3-7L2 2v8h8L6.5 6.5A8 8 0 1 1 4 12Z"/></svg></button>
<button id="motion"><svg viewBox="0 0 24 24"><path/></svg></button></footer>
<script id="data" type="application/octet-stream">${data}</script>
<script>${script}</script></html>`
await mkdir('../Ringside', { recursive: true })
await Promise.all([
  writeFile('../Ringside/index.html', html),
  writeFile('../Ringside/scene.json', JSON.stringify(scene)),
])
console.log(Object.keys(model.objects).length, 'parts,', html.length, 'bytes')
