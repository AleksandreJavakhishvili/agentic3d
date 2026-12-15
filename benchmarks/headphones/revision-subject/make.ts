// Run node --import tsx make.ts here. Dimensions in millimetres.
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { NodeIO, getBounds } from '@gltf-transform/core'
import { evaluate } from '../../../src/scene.js'
import { glb } from '../../../src/glb.js'
import { compose } from '../../../src/compose.js'
const {mat,add,box,tube,light,save}=compose('Nocturne')
type V=[number,number,number]
const {PI,sin,cos,sqrt}=Math, deg=PI/180
const leather=mat('Forest leather','#042b19',.54,'matte',{scale:.38,pigment:.014,roughness:.13,bump:.14})
const welt=mat('Fern piping','#29583e',.37)
const green=mat('Forest enamel','#0d4029',.28,'metal')
const rubber=mat('Soft keys','#142f23',.48)
const dark=mat('Recess','#07130e',.65)
const mesh=mat('Acoustic cloth','#193629',.84,'matte',{scale:.48,pigment:.52,bump:.55})
const silver=mat('Satin aluminium','#c4cbd2',.32,'metal',{scale:.22,roughness:.15})
const steel=mat('Turned aluminium','#929eac',.305,'metal',{scale:.26,pigment:.018,roughness:.23,bump:.06})
const bright=mat('Diamond cut','#e1e7ee',.18,'metal')
const slate=mat('Titanium','#526175',.28,'metal')
const gold=mat('Champagne gold','#efd09a',.25,'metal')
const floor=mat('Warm stone','#d9d5cf',.86)
const path=(n:number,f:(t:number)=>V)=>Array.from({length:n+1},(_,i)=>f(i/n))
const tilt=10*deg,C=cos(tilt),S=sin(tilt)
const height=48*C+8*S+1.6
for(const s of [-1,1]){
 // Local x points out through the driver. The two cups lean inward at the foot.
 const pos=(x:number,y=0,z=0):V=>[s*(62+x*C+z*S),y,height+z*C-x*S]
 const disk=(m:string,d:number,r:number,h:number,y=0,z=0)=>add('cylinder',m,pos(d,y,z),[2*r,2*r,h],[0,s*100,0])
 const ring=(m:string,d:number,r:number,w:number)=>tube(m,path(120,t=>pos(d,r*cos(2*PI*t),r*sin(2*PI*t))),w)
 disk(green,0,49,16)
 disk(rubber,-8,48,3)
 ring(green,-7,47,2)
 ring(slate,-5.8,48.95,.45)
 disk(silver,8,48,3.2)
 ring(silver,8,48,1.6)
 disk(slate,11,46.8,3.5)
 ring(bright,10,46.7,.6)
 disk(silver,13,44.8,3)
 ring(silver,13,44.8,1.5)
 disk(dark,14.55,42.5,.6)
 ring(bright,14.55,42.6,.46)
 disk(steel,15,40.9,1.45)
 ring(steel,15,40.9,.72)
 ring(bright,15.68,39.6,.18)
 ring(slate,15.72,37.9,.12)
 // Fine lathe marks on the circular face
 const R=40, depth=7
 // Ellipsoidal cap meets the flat annulus at the inner trim
 add('sphere',steel,pos(13.5),[2*depth,2*R,2*R],[0,s*10,0])
 for(let i=0;i<60;i++){
  const r=2+i*.60
  ring(steel,13.5+depth*sqrt(1-(r/R)**2)-.033,r,.068)
 }
 disk(mesh,-10,31,2.5)
 ring(dark,-11,27,1.3)
 ring(leather,-16,38.4,12.9)
 ring(leather,-22,38,11.6)
 ring(welt,-19.8,50.53,.46)
 ring(leather,-25,38,9.6)
 // Fork and transverse hinge bearings
 tube(silver,path(64,t=>pos(1,54*cos(t*PI),57*sin(t*PI))),3.45,['round','round'])
 for(const side of [-1,1]){
  const hub=(m:string,y:number,r:number,h:number)=>add('cylinder',m,pos(1,side*y),[2*r,2*r,h],[90,0,0])
  hub(rubber,49,7.8,4)
  hub(slate,51,7,3)
  hub(silver,54.5,6.3,5.6)
  hub(green,57.35,4.9,.65)
  hub(gold,57.75,3.35,.65)
  hub(slate,58.12,1.35,.22)
 }
 const block=(m:string,z:number,w:number,l:number,h:number,r:number)=>box(m,pos(1,0,z),[w,l,h],r,[0,s*10,0])
 block(silver,58,7.6,18,9,3)
 block(slate,65,5.5,13,15,2)
 block(gold,67,7,16,1.8,.8)
 block(green,75,10,25,14,2.5)
 block(silver,81,11,29,3,1.2)
 if(s===1){
  // Recessed volume rocker and separate function key
  for(const [angle,len] of [[-25,15],[-43,7]]){
   const a=angle*deg
   const key=(m:string,R:number,w:number,h:number,l:number)=>box(m,pos(0,-R*cos(a),R*sin(a)),[w,h,l],1.2,[-angle,10,0])
   key(dark,48.8,8,2,len+2)
   key(angle===-25?silver:gold,50,5.7,2.6,len)
  }
 }
}
// Padded crown with longitudinal quilting and polished edge beading
const crown=(m:string,offset:number,y:number,r:number,extent=94)=>{
 tube(m,path(100,t=>{
  const a=(2*t-1)*extent*deg
  return [(77+offset)*sin(a),y,139+(76+offset)*cos(a)]
 }),r,['round','round'])
}
for(let i=-2;i<=2;i++) crown(leather,0,i*5.95,4.1)
for(const s of [-1,1]){
 crown(welt,-1.4,s*15,.95)
 crown(silver,-2.9,s*14.6,.72)
}
for(let i=-1;i<=1;i++) crown(leather,-5.1,i*8.9,6.35,88)
const base=box(floor,[0,0,-3],[2400,2400,6],0)
light([-185,-235,357],260,940000,'#fff6eb')
light([285,-70,265],170,330000,'#edf4ff')
light([-80,205,300],175,860000,'#f3f7ff')
console.log(await save([550,-510,290],[0,0,104],265,{width:1024,height:1024,samples:64,ground:{floor:base,tolerance:.001},autoExposure:{objects:'auto'}}))

// Keep the studio at its authored scale. Size only the Y-up product export.
const product=JSON.parse(await readFile('scene.json','utf8'))
delete product.parts[base]
delete product.materials[floor]
const io=new NodeIO()
const document=await io.readBinary(await glb(evaluate(product),{shot:false}))
const root=document.getRoot().listScenes()[0].listChildren()[0]
const {min,max}=getBounds(root)
const scale=root.getScale()[0]*.2/(max[1]-min[1])
root.setScale([scale,scale,scale])
await writeFile('product.glb',await io.writeBinary(document))

// Check the saved binary, including the two independent cup contacts.
const bytes=await readFile('product.glb')
const json=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)))
assert(!json.cameras && !json.extensionsUsed?.includes('KHR_lights_punctual'))
const exported=(await io.readBinary(bytes)).getRoot()
const bounds=getBounds(exported.listScenes()[0])
const heightM=bounds.max[1]-bounds.min[1]
assert(Math.abs(heightM-.2)<1e-6)
const nodes=exported.listNodes().filter(n=>n.getMesh())
assert.deepEqual(nodes.map(n=>n.getName()).sort(),Object.keys(product.parts).sort())
const gaps=[Infinity,Infinity]
for(const node of nodes){
 const part=product.parts[node.getName()]
 for(const prim of node.getMesh()!.listPrimitives())
  assert.equal(prim.getMaterial()?.getName(),part.material)
 const side=Number(part.position[0]>0)
 gaps[side]=Math.min(gaps[side],getBounds(node).min[1])
}
assert(gaps.every(gap=>Math.abs(gap)<1e-6))
console.log({heightM,gaps,parts:nodes.length,materials:exported.listMaterials().length})
