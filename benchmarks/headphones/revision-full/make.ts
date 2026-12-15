// Run node --import tsx make.ts in this directory. All dimensions in mm.
import { readFile } from "node:fs/promises"
import { NodeIO, getBounds } from "@gltf-transform/core"
import { evaluate } from "../../../src/scene.js"
import { glb } from "../../../src/glb.js"
import { compose } from '../../../src/compose.js'
const {mat,add,box,tube,light,save}=compose('Nocturne')
type V=[number,number,number]
const pi=Math.PI, C=Math.cos,S=Math.sin
const leather=mat('Forest nappa','#123b2b',.48,'matte',{scale:.44,pigment:.12,roughness:.19,bump:.105})
const edge=mat('Pine welt','#285640',.4,'matte',{scale:.4,bump:.17})
const forest=mat('Anodized forest','#174431',.31,'metal')
const gap=mat('Joint gasket','#08160f',.55)
const mesh=mat('Acoustic knit','#0d251b',.84,'matte',{scale:.55,bump:.66,pigment:.55})
const silver=mat('Satin aluminum','#c7cdd2',.31,'metal',{scale:.23,roughness:.17,bump:.065})
const face=mat('Spun titanium','#a5b1bf',.43,'metal',{scale:.19,roughness:.24,bump:.09})
const bevel=mat('Polished cuts','#e2e7eb',.18,'metal')
const gold=mat('Champagne gold','#e8cb96',.26,'metal')
const floor=mat('Warm grey','#d5d1cb',.82)
const base=box(floor,[0,0,-3],[3000,3000,6],0)
function path(n:number,f:(t:number)=>V){return Array.from({length:n+1},(_,i)=>f(i/n))}
const tilt=6*pi/180, h=35*C(tilt)+12.5-18*S(tilt)
for(const side of [-1,1]){
  // Axial station a, fore/aft y and radial height z in each tilted cup.
  const p=(a:number,y=0,z=0):V=>[side*(68+(a-68)*C(tilt)+z*S(tilt)),y,h+z*C(tilt)-(a-68)*S(tilt)]
  const rot:V=[0,90+side*6,0]
  function disk(m:string,a:number,r:number,w:number,y=0,z=0){
    add('cylinder',m,p(a,y,z),[2*r,2*r,w],rot)
  }
  function ring(m:string,a:number,r:number,w:number){
    tube(m,path(120,t=>p(a,r*C(2*pi*t),r*S(2*pi*t))),w)
  }
  // Soft pads, inset transducer screen and retaining flange
  disk(mesh,58,32,3)
  ring(gap,56,26,1.4)
  ring(leather,50,35,12.5)
  ring(leather,54,35,11.95)
  ring(edge,56.2,46.57,.53)
  disk(forest,62,45.5,6)
  ring(forest,61.5,44,2.2)
  disk(gap,65.4,44,1.5)
  disk(silver,72,44.4,12)
  ring(silver,68.6,42.6,2.8)
  disk(forest,79,43.9,3)
  ring(forest,79.8,41,3.35)
  disk(forest,82.3,41,3)
  ring(bevel,83.3,39.9,.65)
  disk(gap,84,39.1,1)
  ring(gold,84.35,37.95,.57)
  disk(face,85,36.65,2.2)
  ring(face,85.1,35.9,1.06)
  ring(bevel,86.05,34.8,.16)
  for(const r of [33.8,33.3,32.8,32.3])ring(face,86.07,r,.095)
  // Swivels and continuous fork
  for(const sign of [-1,1]){
    const axle=(m:string,y:number,r:number,w:number)=>add('cylinder',m,p(72,sign*y),[2*r,2*r,w],[90,0,0])
    axle(gap,45,6,3)
    axle(silver,48.9,5.65,6)
    axle(forest,52,4.4,.8)
    axle(gold,52.45,2.2,.55)
  }
  tube(silver,path(64,t=>p(72,49*C(pi*t),49*S(pi*t))),3.15)
  // Telescoping stem and headband ferrule
  const stem=(m:string,z:number,w:number,d:number,l:number,r:number)=>box(m,p(72,0,z),[w,d,l],r,[0,side*6,0])
  stem(silver,55,7.5,15,15,3.1)
  stem(gap,61,9,17,3,1.2)
  stem(forest,69,14,28,16,5)
  const trim:V[]=[]
  for(let k=0;k<4;k++){
    for(let j=0;j<=12;j++){
      const a=(k+j/12)*pi/2
      trim.push(p(72+(k===0||k===3?2:-2)+4.97*C(a),(k<2?9:-9)+4.97*S(a),65.6))
    }
  }
  tube(gold,[...trim,trim[0]],.63)
  stem(leather,75,15,29,10,4)
  // Raised rocker and selector on the lower front quadrant
  if(side===1){
    for(const [angle,len,m] of [[.43,13,forest],[.81,5,gold]] as const){
      const point=(u:number,r:number)=>p(72,-r*C(angle)+u*S(angle),-r*S(angle)-u*C(angle))
      for(const [material,radius,depth] of [[gap,2.7,44],[m,2.05,45.4]] as const)
        tube(material,[point(-len/2,depth),point(len/2,depth)],radius,['round','round'])
    }
    for(let i=0;i<5;i++){
      const a=1.03+i*.044
      add('sphere',gap,p(72,-44.3*C(a),-44.3*S(a)),[1.25,1.25,1.25])
    }
  }
}
// Upholstered arch with rolled welts and a soft inner bearing surface
function arch(m:string,r:number,y:number,w:number,extra=.078){
  tube(m,path(100,t=>{
    const a=(t-.5)*(pi+2*extra)
    return [r*S(a),y,127+r*C(a)]
  }),w,['round','round'])
}
for(let y=-9;y<=9;y+=1.5)arch(leather,81-.012*y*y,y,7)
for(const s of [-1,1])arch(edge,80,s*15.78,.55)
for(let y=-6;y<=6;y+=1.5)arch(leather,76-.012*y*y,y,6.7,-.2)
light([-220,-250,360],245,920000,'#fff6ed')
light([280,-90,225],190,480000,'#eef5ff')
light([-60,200,305],180,760000,'#ffffff')
light([345,398,66],155,510000,'#fffbf7',[85,0,44])
console.log(await save([480,-535,255],[0,0,101],247,{ground:{floor:base,tolerance:.001},width:1024,height:1024,samples:64,autoExposure:true}))

// Scale the Y-up export only, preserving the millimetre scene and shot.
const product=JSON.parse(await readFile('scene.json','utf8'))
delete product.parts[base]
delete product.materials[floor]
const io=new NodeIO()
const doc=await io.readBinary(await glb(evaluate(product),{shot:false}))
const root=doc.getRoot().listScenes()[0].listChildren()[0]
const {min,max}=getBounds(root)
const scale=.2/(max[1]-min[1])
root.setScale(root.getScale().map(v=>v*scale) as V)
await io.write('product.glb',doc)

const check=(await io.read('product.glb')).getRoot()
const bounds=getBounds(check.listScenes()[0])
const height=bounds.max[1]-bounds.min[1]
const nodes=check.listNodes().filter(n=>n.getMesh())
if(Math.abs(height-.2)>1e-6 || check.listCameras().length || check.listExtensionsUsed().length ||
   nodes.length!==Object.keys(product.parts).length ||
   nodes.some(n=>!product.parts[n.getName()]) ||
   check.listMaterials().some(m=>!product.materials[m.getName()]))
  throw Error('Unexpected product export')
console.log({height,bounds,parts:nodes.length,materials:check.listMaterials().length})
