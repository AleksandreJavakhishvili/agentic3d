import { readFileSync, writeFileSync } from 'node:fs'
import usage from './usage.json' with { type: 'json' }
import timings from './timings.json' with { type: 'json' }
import { estimate, scenarios } from '../../tools/agent-cost.mjs'

const engines = ['agentic3d', 'blender']
const verdicts = {
  4: 'Both blind reviewers favored Agentic3D on face and grip, and Blender overall. The Agentic3D artist made seven API discovery calls.',
  5: 'Both blind reviewers favored Blender on all five criteria. Agentic3D used the compact API and needed two validation fixes.',
  6: 'Both blind reviewers preferred Agentic3D for grip and stance. Both preferred Blender for lighting, materials and overall finish. Agentic3D needed two validation fixes.',
  7: 'Both blind reviewers chose Blender overall and Agentic3D for grip and stance. Both scripts ran on the first attempt. Counts cover authoring only.',
}
const pictures = Object.fromEntries(
  Object.keys(usage).map((round) => [
    round,
    engines.map(
      (engine) =>
        'data:image/png;base64,' +
        readFileSync(
          new URL('../pip/round' + round + '/' + engine + '/result.png', import.meta.url),
        ).toString('base64'),
    ),
  ]),
)
const times = timings.results
  .map(
    ({ backend, agentic, cycles }) =>
      '<tr><th>' +
      backend.toUpperCase() +
      '</th><td>' +
      (agentic.medianMs / 1000).toFixed(3) +
      ' s</td><td>' +
      (cycles.medianMs / 1000).toFixed(3) +
      ' s</td></tr>',
  )
  .join('')
const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pip · Agent cost study</title>
<style>
*{box-sizing:border-box}body{background:#f7f4ed;color:#202c2b;margin:0 auto;max-width:950px;font:16px/1.5 system-ui;padding:4vw}
h1,h2{font:normal clamp(32px,6vw,54px)/1 Georgia;margin:12px 0}h2{font-size:30px;margin-top:36px}
header,nav,.split,.rates{display:flex;gap:14px;align-items:center;justify-content:space-between}
small,label,figcaption{font:600 12px/1.5 system-ui;letter-spacing:1px;text-transform:uppercase}
small{color:#08645c}button{background:transparent;border:1px solid #8f9b94;padding:8px 14px;border-radius:36px;cursor:pointer;color:inherit}
[aria-pressed=true]{background:#174943;border-color:#174943;color:white}
figure{margin:0;flex:1;min-width:0}img{width:100%;display:block;border-radius:10px}figcaption{margin:8px 0}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{border-bottom:1px solid #ccc7bc;padding:8px 0;text-align:right;width:29%}
th:first-child{text-align:left;width:42%}tbody th{font-weight:400}
.rates{align-items:end}label{flex:1;min-width:0}input{display:block;margin-top:4px;padding:9px;width:100%;border:1px solid #c3bfb5;border-radius:5px;font-size:17px}
output{display:block;background:#174943;color:white;padding:18px;margin:20px 0;font-size:19px;border-radius:10px}
p{max-width:75ch;color:#4a5753}#verdict{margin:7px 0 20px}
@media(max-width:580px){body{font-size:14px}header{display:block}nav{justify-content:start}small,label,figcaption{font-size:10px;letter-spacing:0}nav{margin-bottom:12px}}
</style>
<small>Agentic3D / comparative benchmark</small>
<header><h1>Pip · Agent cost</h1><nav>${Object.keys(usage).map(n => '<button value="'+n+'">Round '+n+'</button>').join('')}</nav></header>
<div class="split"><figure><img alt="Agentic3D submission"><figcaption>Agentic3D</figcaption></figure><figure><img alt="Blender submission"><figcaption>Blender</figcaption></figure></div>
<p id="verdict"></p>
<table><thead><tr><th>Artist task</th><th>Agentic3D</th><th>Blender</th></tr></thead><tbody id="counts"></tbody></table>
<h2>Estimate token cost</h2>
<p>Enter rates per million tokens in the same currency. Defaults are illustrative weights. They do not represent a provider’s prices or a subscription bill.</p>
<div class="rates"><label>Uncached input<input type="number" step="any" min="0" value="1"></label><label>Cached input<input type="number" step="any" min="0" value="0.1"></label><label>Output<input type="number" step="any" min="0" value="5"></label></div>
<output aria-live="polite"></output>
<p>Each total includes the artist’s full task, including context, tool responses and retries. The tasks used the same model and art prompt with separate tool instructions. The matched estimate gives both agents the combined cache hit rate. The no-cache estimate prices all input at the uncached rate. Both keep the original token counts. Reviewer and orchestration costs are excluded.</p>
<h2>Separate render benchmark</h2>
<table><thead><tr><th>Median time</th><th>Agentic3D</th><th>Blender</th></tr></thead><tbody>${times}</tbody></table>
<p>One shared round-four mesh on Apple M5 Max, 1024 square at 64 fixed samples. Three timed renders per backend after warmup. Includes PNG writing. The lighting models and image processing differ. Render time is excluded from the token estimate.</p>
<script>
${estimate.toString()}
${scenarios.toString()}
const usage=${JSON.stringify(usage)},pictures=${JSON.stringify(pictures)}
const select=s=>document.querySelector(s), all=s=>[...document.querySelectorAll(s)]
const verdicts=${JSON.stringify(verdicts)}
let round=Number(Object.keys(usage).at(-1))
function update(){
const rows=[usage[round].agentic3d,usage[round].blender]
select('#counts').innerHTML=Object.entries({calls:'Tool calls',input:'All input',uncached:'Uncached input',cached:'Cached input',output:'Output',total:'Total tokens'}).map(([k,title])=>'<tr><th>'+title+'</th>'+rows.map(r=>'<td>'+r[k].toLocaleString('en-US')+'</td>').join('')+'</tr>').join('')
const rates=all('input').map(i=>i.valueAsNumber),out=select('output')
if(!rates.every(n=>Number.isFinite(n)&&n>=0)){out.textContent='Enter three nonnegative rates.';return}
const costs=scenarios(rows,rates)
const line=([a,b])=>'Agentic3D '+a.toFixed(5)+'  ·  Blender '+b.toFixed(5)+(a===b?'  ·  Equal cost':b?'  ·  Agentic3D '+(100*Math.abs(a/b-1)).toFixed(1)+'% '+(a<b?'lower':'higher'):'')
out.innerHTML='Observed cache · '+line(costs.observed)+'<br>Both at '+(100*costs.share).toFixed(1)+'% cached · '+line(costs.matched)+'<br>No cache · '+line(costs.cold)
}
function show(n){
round=n
all('button').forEach(b=>b.setAttribute('aria-pressed',String(n===Number(b.value))))
all('img').forEach((img,i)=>img.src=pictures[n][i])
select('#verdict').textContent=verdicts[n]
update()
}
all('button').forEach(b=>b.onclick=()=>show(Number(b.value)))
all('input').forEach(i=>i.oninput=update);show(round)
</script></html>`
writeFileSync(new URL('../../../Agent cost.html', import.meta.url), html)
