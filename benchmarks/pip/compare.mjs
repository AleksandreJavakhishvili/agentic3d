import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'

const read = (name) => readFileSync(new URL(name, import.meta.url))
const studies = {
  original: ['01 / Original one shot', 'Pip comparison', 'result.png'],
  fixed: ['02 / Same lights · updated engine', 'Pip same lights', 'fixed.png'],
  lighting: ['03 / Updated engine + camera fill', 'Pip relit', 'portrait.png'],
  repair: ['05 / Normal repair follow-up', 'Pip repair comparison', 'repaired.png'],
  review: ['06 / Round two · before and after', 'Pip review', 'result.png'],
  fresh: ['04 / Fresh one shot', 'Pip round 2', 'result.png'],
}
const mode = process.argv[2] ?? 'original'
if (!Object.hasOwn(studies, mode))
  throw Error('Choose original, fixed, lighting, fresh, repair or review')
const [heading, filename, render] = studies[mode]
const review = mode === 'review'
const note = review
  ? 'The first two images are independent one-shot submissions. The third changes only the mesh normals in Agentic3D. Look at the cream tail tip and the edges of the ears.'
  : mode === 'repair'
    ? 'Agentic3D’s three flagged meshes have recomputed normals. Blender’s round two submission is unchanged. This is an edited follow-up outside the one-shot trial.'
    : mode === 'lighting' || mode === 'fixed'
      ? 'Blender’s first render is held fixed. Agentic3D reuses its first scene and camera with the updated renderer' +
        (mode === 'lighting'
          ? ' and an automatically selected fill and exposure based on a manually chosen face region.'
          : ' and original lights.')
      : 'Each agent authored its own geometry from the same brief without seeing a preview.'
const root = review || mode === 'fresh' || mode === 'repair' ? 'round2/' : ''
const entries = [
  ['Blender', 'blender/result.png'],
  ['Agentic3D', 'agentic3d/' + render],
]
if (review) entries.push(['Agentic3D · repaired', 'agentic3d/repaired.png'])
const runs = entries.map(([name, path]) => {
  const bytes = read(root + path)
  const { width, height } = PNG.sync.read(bytes)
  if (width !== 1024 || height !== 1024) throw Error('Expected square 1024px PNG in ' + path)
  const hash = createHash('sha256').update(bytes).digest('hex')
  console.log(path, hash)
  return { name, hash, image: bytes.toString('base64') }
})
// Deterministic order based on file content, independent of engine names.
if (!review) runs.sort((a, b) => a.hash.localeCompare(b.hash))
const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pip · Render study</title>
<style>
*{box-sizing:border-box}
body{margin:auto;background:#10181e;color:#faf5eb;font:16px/1.55 system-ui;max-width:1900px;padding:3vw}
header,main,footer,nav{display:flex;gap:1.5vw;align-items:center;justify-content:space-between}
section{flex:1;min-width:0}
h1{font:normal clamp(28px,4vw,66px)/1 Georgia;margin:.18em 0 .45em}
small,summary{color:#7be1c1;letter-spacing:.13em;font:600 12px monospace;text-transform:uppercase}
p{max-width:86ch;color:#c6d3d9}
img{display:block;width:100%;border-radius:10px;cursor:zoom-in}
button{cursor:pointer;background:#80eac7;color:#10212c;border:none;border-radius:24px;padding:12px 20px;font:bold 14px system-ui}
nav{padding:12px 0;color:#ffcb97}
details{margin:1em 0}summary{cursor:pointer}
dialog{border:0;background:transparent;padding:0;max-width:96vw;max-height:96vh}dialog::backdrop{background:#000d}dialog img{width:min(94vw,94vh,1024px);cursor:zoom-out}
@media(max-width:680px){main,footer{display:block}button{padding:10px}}
</style>
<header><div><small>${heading} · Codex</small><h1>Pip, the courier</h1></div><button id="reveal">${review ? 'Hide engines' : 'Reveal engines'}</button></header>
<main>${runs.map(({ image, name }, i) => `<section><img tabindex="0" alt="Render ${'ABC'[i]}. Open full size" src="data:image/png;base64,${image}"><nav><strong>${'ABC'[i]} &nbsp; <span ${review ? '' : 'hidden'}>${name}</span></strong>1024 × 1024</nav></section>`).join('')}</main>
<footer><p>Compare expression, silhouette, materials, lighting and fidelity to the brief. Select an image to enlarge it. ${note}</p></footer>
<details><summary>Read the shared prompt</summary><p>${read('prompt.txt').toString().replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</p></details>
<dialog><img alt="Enlarged render"></dialog>
<script>
const dialog=document.querySelector('dialog')
for(const img of document.querySelectorAll('main img')){
 img.onclick=()=>{dialog.firstChild.src=img.src;dialog.showModal()}
 img.onkeydown=e=>{if(e.key==='Enter')img.click()}
}
dialog.onclick=()=>dialog.close()
const button=document.querySelector('button')
button.onclick=()=>{
 for(const name of document.querySelectorAll('span'))name.hidden=!name.hidden
 button.textContent=document.querySelector('span').hidden?'Reveal engines':'Hide engines'
}
</script></html>`
writeFileSync(new URL('../../../' + filename + '.html', import.meta.url), html)
