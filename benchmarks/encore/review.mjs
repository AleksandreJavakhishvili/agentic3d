// Local review of paired exports, including exact seeking and all usage figures.
import { readFileSync, writeFileSync } from 'node:fs'
import { file } from './study.mjs'
const load = (name) => JSON.parse(readFileSync(file(name + '.json')))
const usage = load('usage'),
  scores = load('scores'),
  visibility = load('visibility')
const pair = ['agentic3d', 'blender']
const stages = ['first', 'revision']
const num = (n) => n.toLocaleString('en-US')
const row = (label, values) =>
  '<tr><th>' + label + '</th>' + values.map((x) => '<td>' + x + '</td>').join('') + '</tr>'
const phase = (t) =>
  row(
    t === 'first' ? 'Creation' : t === 'revision' ? 'Revision' : 'Total',
    pair.map((name) => {
      const x = usage[t][name]
      return (x.elapsedMs / 1000).toFixed(1) + ' s · ' + num(x.total) + ' tokens'
    }),
  )
const sections = stages.map((stage, i) => {
  const suffix = i ? '-edit' : ''
  const names = pair.map((name) => name + suffix)
  return (
    '<article ' +
    (i ? 'hidden' : '') +
    '><video muted loop playsinline preload="auto" src="data:video/mp4;base64,' +
    readFileSync(file('playback' + suffix + '.mp4'), 'base64') +
    '"></video><table>' +
    row(
      'Second stroke / first',
      names.map((n) => (100 * scores[n].ratio).toFixed(1) + '%'),
    ) +
    row(
      'Minimum visible baton',
      names.map((n) => visibility.results[n].results[0].leastVisible.visible + ' px'),
    ) +
    row(
      'GLB size',
      names.map((n) => num(scores[n].bytes) + ' bytes'),
    ) +
    '</table></article>'
  )
})
writeFileSync(
  file('review.html'),
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Encore · Motion review</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#101e2b;color:#eaf2fa;font:15px/1.45 system-ui}main{max-width:960px;margin:auto;padding:18px}header,nav{display:flex;align-items:center;gap:8px;flex-wrap:wrap}header{justify-content:space-between}h1{font-size:21px;font-weight:550}button,select{padding:8px 12px;border:1px solid #577083;background:#1d3142;border-radius:8px;color:inherit;font:inherit;cursor:pointer}button[aria-pressed=true]{color:#0f2531;background:#92e0cb}video{display:block;width:100%;border-radius:14px}nav{margin:14px 0}input{accent-color:#92e0cb;flex:1;min-width:100px}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:clamp(12px,2vw,15px);font-variant-numeric:tabular-nums}td,th{padding:7px 3px;border-bottom:1px solid #304253;text-align:right}th{text-align:left;color:#b0c4d4;font-weight:500}th:first-child{width:24%}p{font-size:13px;color:#b0c4d4}output{min-width:5em;text-align:center}b{color:#92e0cb}
</style>
<main><header><h1><b>Encore</b> · Motion review</h1><div><button aria-pressed="true" id="first">Original</button> <button aria-pressed="false" id="revision">Revision</button></div></header>
${sections.join('')}
<nav><button id="play">Play</button><button id="prev" aria-label="Previous frame">−1</button><button id="next" aria-label="Next frame">+1</button><input type="range" min="0" max="47" value="0" aria-label="Frame"><output></output><select aria-label="Playback speed"><option value="1">1×</option><option value=".5">½×</option><option value=".25">¼×</option></select></nav>
<table>${row('Agent work', ['Agentic3D', 'Blender'])}${[...stages, 'combined'].map(phase).join('')}</table>
<p>Same player and lighting · 24 fps · 2 s. The revision calls for a second stroke 40–70% as large as the first. Visibility is measured on the named baton mesh at 320 × 320 with a 340 mm span. Artists may divide the mesh differently. Token counts include cached input. Times sum artist sessions.</p></main>
<script>
const articles=[...document.querySelectorAll('article')], buttons=[...document.querySelectorAll('header button')]
const slider=document.querySelector('input'),speed=document.querySelector('select'),toggle=document.querySelector('#play')
let video=document.querySelector('video')
function draw(){
 const frame=Math.min(47,Math.floor(video.currentTime*24+.0001))
 slider.value=frame
 document.querySelector('output').value=(frame+1)+' / 48'
 toggle.textContent=video.paused?'Play':'Pause'
}
function resume(){video.playbackRate=+speed.value;video.play().catch(draw)}
buttons.forEach((btn,i)=>btn.onclick=()=>{
 const t=video.currentTime,playing=!video.paused
 video.pause()
 articles.forEach((a,j)=>{a.hidden=j!==i;buttons[j].setAttribute('aria-pressed',String(i===j))})
 video=articles[i].querySelector('video')
 video.currentTime=t
 if(playing)resume()
})
function seek(i){video.pause();video.currentTime=((i+48)%48+.01)/24;draw()}
slider.oninput=()=>seek(+slider.value)
document.querySelector('#prev').onclick=()=>seek(+slider.value-1)
document.querySelector('#next').onclick=()=>seek(+slider.value+1)
toggle.onclick=()=>video.paused?resume():video.pause()
speed.onchange=()=>video.playbackRate=+speed.value
function tick(){draw();requestAnimationFrame(tick)}
tick();resume()
</script></html>`,
)
