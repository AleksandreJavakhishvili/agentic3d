import {readFileSync, writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {Vector3 as V, Quaternion as Q, Euler, Matrix4} from 'three'
import {evaluate, glb} from '../../../src/sdk.js'

const scene = JSON.parse(readFileSync('start.json'))
const parts = scene.parts
function attach(name,parent) {
  const part = parts[name]
  part.parent = parent
  part.position = part.position.map((x,i)=>x-parts[parent].position[i])
}
for(const name of Object.keys(parts)) {
  if (/Eye|Ear|glass/.test(name)) attach(name,'head')
  if (/Arm|Hand|Hip|button/.test(name)) attach(name,'body')
}
attach('head','body')

const fps = 24, tracks = new Map()
scene.animation = {duration:2, loop:true, tracks:[]}
const up = new V(0,0,1), forward = new V(0,-1,0)
const maxBend = Math.acos(Math.hypot(30,12,78)/120)
for(let i=0;i<=48;i++) {
  const time = i/fps
  function key(name,value,property='position') {
    const target = 'parts.'+name+'.'+property
    if(!tracks.has(target)) tracks.set(target,{target,interpolation:'linear',keys:[]})
    tracks.get(target).keys.push({time,value:value.toArray().map(x=>+x.toFixed(9))})
  }
  // Ease the bend angle itself so straight knees reverse without a snap.
  const wave = i%24===0 ? 0 : Math.sin(Math.PI*time)
  const bend = maxBend*wave**2
  const x = -30*wave**3, y = 12*wave**4
  const span = 120*Math.cos(bend)
  const axis = new V(x,y,Math.sqrt(span**2-x*x-y*y))
  key('body',axis.clone().add(new V(0,0,80)))
  key('head',new V(0,0,-20*wave*Math.abs(wave)),'rotation')
  const pole = forward.clone().projectOnPlane(axis).setLength(60*Math.sin(bend))
  for(const side of ['left','right']) {
    const ankle = new V(...parts[side+'Ankle'].position)
    const hip = ankle.clone().add(axis)
    const knee = ankle.clone().lerp(hip,.5).add(pole)
    key(side+'Knee',knee)
    for(const [link,a,b] of [['Shin',ankle,knee],['Thigh',knee,hip]]) {
      key(side+link,a.clone().lerp(b,.5))
      const q = new Q().setFromUnitVectors(up,b.clone().sub(a).normalize())
      const {x,y,z} = new Euler().setFromQuaternion(q)
      key(side+link,new V(x,y,z).multiplyScalar(180/Math.PI),'rotation')
    }
  }
}
scene.animation.tracks = [...tracks.values()]
const bytes = Buffer.from(await glb(await evaluate(scene),{motion:{fps},shot:false}))
writeFileSync('result.json',JSON.stringify(scene,null,2)+'\n')
writeFileSync('result.glb',bytes)
const end = 20+bytes.readUInt32LE(12)
const doc = JSON.parse(bytes.toString('utf8',20,end))
// Inspect the baked GLB in its native mm coordinates, before the root basis.
assert.equal(doc.animations.length,1)
const [clip] = doc.animations
function values(index) {
  const a = doc.accessors[index], view = doc.bufferViews[a.bufferView]
  assert.equal(a.count,49)
  const offset = end+8+(view.byteOffset||0)+(a.byteOffset||0)
  return new Float32Array(bytes.buffer,bytes.byteOffset+offset,49*({SCALAR:1,VEC3:3,VEC4:4}[a.type]))
}
const pose = {}
for(const n of doc.nodes.slice(1)) {
  const translation = new V(), rotation = new Q(), scale = new V()
  if(n.matrix) new Matrix4().fromArray(n.matrix).decompose(translation,rotation,scale)
  else {
    if(n.translation) translation.fromArray(n.translation)
    if(n.rotation) rotation.fromArray(n.rotation)
  }
  pose[n.name] = {translation,rotation}
}
let maxStep=0, maxGap=0
const update = clip.channels.map(({target,sampler})=>{
  const s = clip.samplers[sampler]
  assert.equal(s.interpolation||'LINEAR','LINEAR')
  values(s.input).forEach((t,i)=>assert(Math.abs(t-i/fps)<1e-6))
  const data = values(s.output), rot = target.path==='rotation', size=rot?4:3
  assert.deepEqual(data.slice(0,size),data.slice(-size))
  if(target.path==='scale') {
    data.forEach((v,i)=>assert(Math.abs(v-data[i%3])<1e-5))
    return ()=>{}
  }
  const dest = pose[doc.nodes[target.node].name][target.path]
  const read = i=>dest.clone().fromArray(data,i*size)
  if(rot) for(let i=0;i<48;i++) maxStep=Math.max(maxStep,read(i).angleTo(read(i+1))*180/Math.PI)
  return (i,u)=>dest.copy(read(i))[rot?'slerp':'lerp'](read(i+1),u)
})
const pos = name=>pose[name].translation
for(let j=0;j<=4800;j++) {
  const i=Math.min(47,Math.floor(j/100))
  update.forEach(fn=>fn(i,j/100-i))
  if(j%1200===0) {
    const k=j/1200
    assert(pos('body').distanceTo(new V([0,-30,0,30,0][k],12*(k%2),200-42*(k%2)))<.001)
    assert(pose.head.rotation.angleTo(new Q().setFromAxisAngle(up,[0,-20,0,20,0][k]*Math.PI/180))<.001)
  }
  assert(pos('head').distanceTo(pos('body').clone().add(new V(0,-3,101)))<.001)
  for(const side of ['left','right']) {
    for(const part of ['Ankle','Boot','Sole']) assert(pos(side+part).distanceTo(new V(...parts[side+part].position))<.001)
    assert(pos(side+'Knee').y<=.001)
    for(const [name,low,high] of [['Shin','Ankle','Knee'],['Thigh','Knee','Hip']]) {
      const link=pose[side+name]
      for(const [joint,z] of [[low,-30],[high,30]]) {
        const p=new V(0,0,z).applyQuaternion(link.rotation).add(link.translation)
        maxGap=Math.max(maxGap,p.distanceTo(pos(side+joint)))
      }
    }
  }
}
console.log({maxGap,maxStep})
assert(maxGap<.5 && maxStep<15)
