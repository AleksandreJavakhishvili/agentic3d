import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { exportDirectory } from './workspace.js'

type Sample = {
  sample: number
  centerMm: number[]
  loadXY?: number[] | null
  reaction?: { spinTorqueNmm?: number[]; normalN: number; shearN: number; yawMomentNmm: number | null }
  limitingEdgeXY?: number[][]
  edgeMomentNmm?: number | null
  marginMm: number | null
  normalLoads?:
    | {
        object: string
        minN: number
        maxN: number
        exampleN: number
        centerXY: number[] | null
        limitN?: number
        overload?: string
      }[]
    | null
  normalLoadStatus?: string
  capacityStatus?: string
  jointFriction?: string
  contacts: number
  friction?: { status: string }
  failures: string[]
  embedded: string[]
  floating: string[]
}
export async function supportReview(
  axis: string,
  limit: number,
  rows: Sample[],
  polygons: number[][][],
  evidence?: { status: string; samples: number[]; tipping: number[]; noCompression: number[] },
) {
  const proof = evidence && {
    status: evidence.status,
    samples: evidence.samples,
    tipping: evidence.tipping,
    noCompression: evidence.noCompression,
  }
  const data = JSON.stringify({ axis, limit, rows, polygons, proof }).replaceAll('<', '\\u003c')
  const html = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Support study</title>
<style>
*{box-sizing:border-box}body{background:#10191f;color:#edf4f0;font:16px/1.45 system-ui;margin:4vh auto;padding:0 5%;max-width:1040px}
h1{font:normal clamp(30px,5vw,52px) Georgia;margin:0}header,nav,section{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px}
header,section{padding:16px 0}small,footer{color:#a8bac4}output{font:16px monospace}canvas{display:block;width:100%;background:#17252f;border-radius:12px}
input{width:100%;accent-color:#83ebcc}button{font:inherit;border-radius:20px;background:#253945;color:inherit;border:1px solid #506979;padding:5px 14px}
button:disabled{opacity:.4}button:enabled{cursor:pointer}footer{margin:16px 0;font-size:14px}p{min-height:1.5em;margin:8px 0}
#sharing{background:#17252f;padding:16px;border-radius:12px;margin-top:12px}
#sharing[hidden]{display:none}#sharing h2{font-size:16px;margin:0 0 4px}
#bands{height:auto;cursor:crosshair;margin:10px 0}
.force{display:grid;grid-template-columns:1fr 2fr;gap:8px;align-items:center;font:14px monospace;padding:4px 0}
.force span{overflow-wrap:anywhere}
</style>
<header><h1>Support study</h1><div><output id="status"></output><br><small id="proof"></small></div></header>
<canvas width="1440" height="660" aria-label="Top view of support hull and projected load"></canvas>
<section><small>World XY · mm &nbsp; / &nbsp; +Y up</small><output id="margin"></output><output id="contacts"></output></section>
<nav><output id="time"></output><div><button id="first">First failure</button> <button id="worst">Lowest margin</button></div></nav>
<input id="cursor" type="range" min="0" step="1" aria-label="Sample">
<div id="sharing" hidden><h2>Normal force by support</h2>
<small>One possible split over time · click to inspect a sample</small>
<canvas id="bands" width="1440" height="160" aria-label="Illustrative normal load fractions over the clip"></canvas>
<div id="forces"></div>
<small>Each range is independent. These limits use vertical force and tipping moments only. When grip is checked, the passing split also satisfies shear and twist. Lean evidence covers the uncapped footprint only.</small></div>
<p id="detail" aria-live="polite"></p>
<footer>The outline shows the convex contact footprint. The thick segment marks the limiting edge. The dot marks the load on the plane. The faint line tracks its path. Under acceleration a white ring marks the center of mass in plan view. Motion estimates use interior samples. Rotation contributes when inertia is supplied. A ring alone indicates no compressive load.</footer>
<script>
const {axis,limit,rows,polygons,proof}=${data}
const el=id=>document.getElementById(id), cursor=el('cursor'), ctx=document.querySelector('canvas').getContext('2d')
const pathXY=rows.map(r=>r.loadXY===undefined?r.centerMm:r.loadXY)
const points=polygons.flat().concat(rows.map(r=>r.centerMm),pathXY.filter(Boolean))
function bounds(i){let lo=Infinity,hi=-Infinity;for(const p of points){lo=Math.min(lo,p[i]);hi=Math.max(hi,p[i])}return [(lo+hi)/2,hi-lo]}
const [cx,w]=bounds(0),[cy,h]=bounds(1),scale=Math.min(1280/(w||1),540/(h||1))
const x=p=>720+(p[0]-cx)*scale,y=p=>330-(p[1]-cy)*scale
function path(list){ctx.beginPath();let move=true;for(const p of list){if(!p){move=true;continue}if(move)ctx.moveTo(x(p),y(p));else ctx.lineTo(x(p),y(p));move=false}}
const bands=el('bands'),paint=bands.getContext('2d')
const ink=j=>['#83ebcc','#ffc68c','#b0b6ff','#ff98a6'][j]||'hsl('+(j*137%360)+' 70% 76%)'
const sharing=rows.some(r=>r.normalLoadStatus)
el('sharing').hidden=!sharing
bands.onclick=e=>show(Math.min(rows.length-1,Math.floor(rows.length*e.offsetX/bands.clientWidth)))
function reactions(i){
 const list=el('forces'),current=rows[i]
 list.replaceChildren()
 const dx=bands.width/rows.length
 paint.clearRect(0,0,bands.width,bands.height)
 rows.forEach((r,k)=>{
   if(!r.normalLoads)return
   if(r.capacityStatus==='overload'){paint.fillStyle='#ff7048';paint.fillRect(k*dx,0,dx+0.5,12)}
   let y=r.capacityStatus==='overload'?12:0
   const total=r.normalLoads.reduce((s,f)=>s+f.exampleN,0)
   r.normalLoads.forEach((f,j)=>{
     const h=(bands.height-(r.capacityStatus==='overload'?12:0))*f.exampleN/total
     paint.fillStyle=ink(j);paint.fillRect(k*dx,y,dx+0.5,h);y+=h
   })
 })
 paint.fillStyle='#10191f';paint.fillRect((i+0.5)*dx-3,0,6,bands.height)
 paint.fillStyle='#fff';paint.fillRect((i+0.5)*dx-1,0,2,bands.height)
 if(!current.normalLoads){list.textContent='No split available · '+current.normalLoadStatus;return}
 if(current.capacityStatus){
   const note=document.createElement('p')
   note.textContent=({within:'All normal load splits respect the limits.',conditional:'A compliant split exists. Other splits may overload a support.',overload:'No split meets all limits. Showing an unconstrained example.',unresolved:'Joint limits unresolved. Showing an unconstrained example.'})[current.capacityStatus]
   if(current.jointFriction==='infeasible')note.textContent='Normal limits alone pass. Required shear and twist cannot be supplied within these limits.'
   if(current.jointFriction==='unresolved')note.textContent='Normal limits alone pass. Combined grip remains unresolved.'
   note.style.color=current.capacityStatus==='within'?'#83ebcc':'#ffc68c'
   list.append(note)
 }
 current.normalLoads.forEach((f,j)=>{
   const line=document.createElement('div'),name=document.createElement('span'),force=document.createElement('span')
   line.className='force';name.style.color=ink(j);name.textContent=f.object
   force.textContent=f.exampleN.toFixed(2)+' N  ·  range '+f.minN.toFixed(2)+'–'+f.maxN.toFixed(2)+' N'
   if(f.limitN!==undefined)force.textContent+=' · limit '+f.limitN.toFixed(2)+' N · overload '+f.overload
   line.append(name,force);list.append(line)
   if(f.centerXY){
     ctx.strokeStyle=ink(j);ctx.lineWidth=4;ctx.beginPath();ctx.arc(x(f.centerXY),y(f.centerXY),21,0,2*Math.PI);ctx.stroke()
   }
 })
}
function show(i){
 cursor.value=i
 const row=rows[i],poly=polygons[i],bad=row.failures.length>0,color=bad?'#ffa575':'#83ebcc'
 ctx.clearRect(0,0,1440,660)
 ctx.strokeStyle='#3c535e';ctx.lineWidth=2;ctx.setLineDash([9,9]);path(pathXY);ctx.stroke()
 ctx.setLineDash([]);path(poly);ctx.closePath();ctx.fillStyle=color+'20';ctx.strokeStyle=color;ctx.lineWidth=4;ctx.fill();ctx.stroke()
 if(row.limitingEdgeXY){
   ctx.save();ctx.strokeStyle=bad?'#ff7048':'#edfff9';ctx.lineWidth=11;ctx.lineCap='round'
   path(row.limitingEdgeXY);ctx.stroke();ctx.restore()
 }
 if(row.loadXY!==undefined){
   ctx.strokeStyle='#edf4f0';ctx.lineWidth=3;if(row.loadXY){path([row.centerMm,row.loadXY]);ctx.stroke()}
   ctx.beginPath();ctx.arc(x(row.centerMm),y(row.centerMm),19,0,2*Math.PI);ctx.stroke()
 }
 if(pathXY[i]){ctx.beginPath();ctx.arc(x(pathXY[i]),y(pathXY[i]),13,0,2*Math.PI);ctx.fillStyle=color;ctx.fill()}
 if(sharing)reactions(i)
 el('status').style.color=color;el('status').textContent=bad?'Failed':'Passed'
 if(proof){
   const checked=proof.status==='verified' && proof.samples.includes(row.sample)
   let finding='contact evidence'
   if(proof.tipping.includes(row.sample))finding='tipping'
   if(proof.noCompression.includes(row.sample))finding=row.reaction.normalN<0?'downward pull required':'zero normal load'
   el('proof').textContent=checked?'Lean verified '+finding:'No verified evidence for this sample'
 }
 el('time').textContent=row.sample+' '+axis+' · '+(i+1)+' / '+rows.length
 el('margin').textContent=(row.loadXY===null?'No compression':row.marginMm===null?'No footprint area':row.marginMm.toFixed(3)+' mm margin')+' · '+limit+' mm required'
 el('contacts').textContent=row.contacts+' in contact'
 const details=[]
 if(row.reaction)details.push(row.reaction.normalN.toFixed(3)+' N normal',row.reaction.shearN.toFixed(3)+' N shear')
 if(row.reaction?.spinTorqueNmm)details.push('Spin torque ['+row.reaction.spinTorqueNmm.map(v=>v.toFixed(3)).join(', ')+'] N mm')
 if(row.reaction?.yawMomentNmm!=null)details.push(row.reaction.yawMomentNmm.toFixed(3)+' N mm yaw demand')
 if(row.failures.includes('noCompression'))details.push(row.reaction.normalN<0?'Support would need to pull downward':'Zero normal load')
 if(row.edgeMomentNmm!=null)details.push(row.edgeMomentNmm.toFixed(3)+' N mm about limiting edge')
 if(row.friction?.status==='feasible')details.push('Combined friction check passed')
 if(row.failures.includes('limitedFriction'))details.push('No split meets force limits and grip together')
 if(row.failures.includes('twist'))details.push('Insufficient friction for shear and twist together')
 if(row.failures.includes('frictionUnresolved'))details.push('Friction check unresolved')
 if(row.failures.includes('sliding'))details.push('Insufficient static friction')
 if(row.failures.includes('margin'))details.push('Below required margin')
 if(row.failures.includes('contacts'))details.push('Too few contacts')
 if(row.failures.includes('noArea'))details.push('No support area')
 if(row.floating.length)details.push('Floating — '+row.floating.join(', '))
 if(row.embedded.length)details.push('Embedded — '+row.embedded.join(', '))
 el('detail').textContent=details.join(' · ')
}
cursor.max=rows.length-1;cursor.oninput=()=>show(+cursor.value)
function jump(id,index){el(id).disabled=index<0;el(id).onclick=()=>show(index)}
jump('first',rows.findIndex(r=>r.failures.length))
const lowest=Math.min(...rows.map(r=>r.marginMm??Infinity))
jump('worst',rows.findIndex(r=>r.marginMm===lowest))
show(0)
</script></html>`
  const file = join(await exportDirectory(), 'support.html')
  await writeFile(file, html)
  return file
}
