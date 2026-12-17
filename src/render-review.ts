import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { sha256 } from './digest.js'
import { pixelDifference } from './metrics.js'
import { folder, savedShot } from './gallery.js'
import { exportDirectory } from './workspace.js'

import type { Store } from './store.js'
type Entry = { label: string; png: Buffer }
type Reference = { revision: number; renderId: string }

export async function compareRenders(
  store: Store,
  first: Reference,
  second: Reference,
  tolerance: number,
) {
  async function load({ revision, renderId }: Reference) {
    const shot = await savedShot(store, revision, renderId)
    return {
      label: 'r' + revision + ' · ' + shot.label + ' · ' + shot.id,
      png: await readFile(join(folder, renderId, 'render.png')),
    }
  }
  const { html, ...report } = reviewPair(await load(first), await load(second), tolerance)
  const path = join(await exportDirectory(second.revision), 'comparison.html')
  await writeFile(path, html)
  return { first, second, ...report, path }
}

// Keep identities out of the visible page until reveal. This is a review aid,
// not secrecy against someone inspecting the HTML source or PNG metadata.
export function reviewPair(first: Entry, second: Entry, tolerance = 0) {
  const metrics = pixelDifference(PNG.sync.read(first.png), PNG.sync.read(second.png), tolerance)
  const hashes = [sha256(first.png), sha256(second.png)]
  const displayOrder = hashes[0] <= hashes[1] ? [0, 1] : [1, 0]
  const order = displayOrder.map((i) => [first, second][i])
  const escape = (s: string) =>
    s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Render comparison</title>
<style>
*{box-sizing:border-box}body{background:#141619;color:#eee;margin:0 auto;padding:3vw;font:15px/1.55 system-ui;max-width:2000px}
header,nav,footer{display:flex;align-items:center;flex-wrap:wrap;gap:10px}header,footer{justify-content:space-between}
h1{font:normal clamp(24px,3vw,46px) Georgia;margin:5px 0}small{color:#96dfc7;font:12px monospace;letter-spacing:.1em}
button{font:inherit;border:1px solid #53575b;border-radius:24px;background:#212529;color:inherit;padding:7px 16px;cursor:pointer}
button[aria-pressed=true],#reveal{background:#a2e9d0;color:#15241e}
main{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:20px auto;position:relative}
img,canvas{width:100%;display:block;min-width:0}canvas{display:none}
.wipe,.delta{display:block;max-width:min(100%,${metrics.width}px)}
.wipe img+img{position:absolute;inset:0;clip-path:inset(0 0 0 var(--split,50%))}
.wipe:after{content:'';position:absolute;inset:0 auto 0 var(--split,50%);width:1px;background:white}
.delta img{display:none}.delta canvas{display:block}
input{width:100%;accent-color:#a2e9d0}footer{color:#bed0cc;overflow-wrap:anywhere}
details{margin-top:20px;color:#abb5bd}summary{cursor:pointer}
@media(max-width:650px){main{grid-template-columns:1fr}}
</style>
<header><div><small>RENDER REVIEW / ${metrics.width} × ${metrics.height}</small><h1>Compare renders</h1></div>
<nav><button aria-pressed="true" data-mode="pair">Side by side</button><button data-mode="wipe">Wipe</button><button data-mode="delta">Difference ×4</button><button id="reveal">Reveal labels</button></nav></header>
<main>${order.map(({ png }, i) => `<img alt="Image ${i ? 'B' : 'A'}" src="data:image/png;base64,${png.toString('base64')}">`).join('')}<canvas width="${metrics.width}" height="${metrics.height}"></canvas></main>
<input type="range" aria-label="Wipe position" hidden>
<footer>${order.map(({ label }, i) => `<div>${i ? 'B' : 'A'} <span hidden>${escape(label)}</span></div>`).join('')}</footer>
<details><summary>Pixel measurements</summary>RGB RMSE ${metrics.rmse.toFixed(3)} · Maximum channel error ${metrics.peak} · ${metrics.changed.toLocaleString('en-US')} pixels differ by more than ${tolerance} of 255 in at least one channel. Pixel differences measure change only.</details>
<script>
const main=document.querySelector('main'), slider=document.querySelector('input'), reveal=document.querySelector('#reveal')
reveal.onclick=()=>{for(const span of document.querySelectorAll('span'))span.hidden=!span.hidden
reveal.textContent=document.querySelector('span').hidden?'Reveal labels':'Hide labels'}
slider.oninput=()=>main.style.setProperty('--split',slider.value+'%')
let drawn=false
async function difference(){
 const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true})
 const images=[...document.images]
 await Promise.all(images.map(i=>i.decode()))
 const [a,b]=images.map(i=>{ctx.drawImage(i,0,0);return ctx.getImageData(0,0,i.naturalWidth,i.naturalHeight)})
 for(let i=0;i<a.data.length;i++)a.data[i]=i%4===3?255:4*Math.abs(a.data[i]-b.data[i])
 ctx.putImageData(a,0,0)
 drawn=true
}
for(const button of document.querySelectorAll('[data-mode]'))button.onclick=()=>{
 main.className=button.dataset.mode
 slider.hidden=main.className!=='wipe'
 for(const b of document.querySelectorAll('[data-mode]'))b.setAttribute('aria-pressed',String(b===button))
 if(main.className==='delta'&&!drawn)difference()
}
</script></html>`
  return { html, metrics, hashes, displayOrder }
}
