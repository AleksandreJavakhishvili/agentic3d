// From a2: export AGENTIC3D_HOME=$(mktemp -d)
// node --import tsx scripts/generate.mjs
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { Euler, Quaternion, Vector3 } from 'three'
import { NodeIO } from '@gltf-transform/core'
import { evaluate, glb, auditGlbMotion } from '../../../../src/sdk.js'

const file = name => new URL('../' + name, import.meta.url)
const scene = JSON.parse(readFileSync(file('start.json')))
const tracks = new Map(scene.animation.tracks.map(t => [t.target.slice(6), t.keys]))
const sides = ['left', 'right']
const up = new Vector3(0, 0, 1)
const midpoint = (a,b) => a.clone().lerp(b, 0.5)
const body = tracks.get('body.position')
assert.equal(body.length, 49)
for (const [i, key] of body.entries()) {
  assert.equal(key.time, i / 24)
  // Preserve the source easing independently on each axis.
  const [x,y,z] = key.value
  const center = new Vector3(x * (i < 24 ? 36 : 24) / 30, y,
    200 - (200 - z) * (i < 24 ? 54 : 30) / 42)
  key.value = center.toArray()
  for (const side of sides) {
    const set = (field, value) => { tracks.get(side + field)[i].value = value }
    const hip = center.clone().add(new Vector3(...scene.parts[side+'Hip'].position))
    const ankle = new Vector3(...scene.parts[side+'Ankle'].position)
    // The two equal-radius spheres intersect in a circle normal to the leg.
    const axis = hip.clone().sub(ankle)
    const radius = Math.sqrt(60 ** 2 - axis.lengthSq() / 4)
    const forward = new Vector3(0,-1,0).projectOnPlane(axis.normalize()).normalize()
    const knee = midpoint(hip, ankle).addScaledVector(forward, radius)
    set('Knee.position', knee.toArray())
    function link(name, bottom, top) {
      const direction = top.clone().sub(bottom)
      assert(Math.abs(direction.length() - 60) < 1e-8)
      const q = new Quaternion().setFromUnitVectors(up, direction.normalize())
      const angles = new Euler().setFromQuaternion(q, 'XYZ')
      set(name+'.position', midpoint(bottom, top).toArray())
      set(name+'.rotation', [angles.x, angles.y, angles.z].map(a => a * 180 / Math.PI))
    }
    link('Shin', ankle, knee)
    link('Thigh', knee, hip)
  }
}
const bytes = await glb(await evaluate(scene), {motion:{fps:24},shot:false})
const root = (await new NodeIO().readBinary(bytes)).getRoot()
assert.equal(root.listAnimations().length, 1)
for (const channel of root.listAnimations()[0].listChannels()) {
  const sampler = channel.getSampler()
  const times = sampler.getInput().getArray()
  assert.equal(times.length, 49)
  times.forEach((t,i) => assert(Math.abs(t-i/24)<1e-6))
}
function output(node, path) {
  return root.listAnimations()[0].listChannels().find(c =>
    c.getTargetNode().getName() === node && c.getTargetPath() === path
  ).getSampler().getOutput()
}
const positions = output('body pivot', 'translation')
const turns = output('head pivot', 'rotation')
const neutral = [0,0,200]
for (const [i,target] of [neutral,[-36,12,146],neutral,[24,12,170],neutral].entries()) {
  assert.deepEqual(positions.getElement(12*i, []), target)
  const [x,y,z,w] = turns.getElement(12*i, [])
  assert(x === 0 && y === 0)
  assert(Math.abs(Math.atan2(z,w)*360/Math.PI - [0,-20,0,20,0][i]) < 1e-5)
}
const audit = await auditGlbMotion(bytes, {
  chains: sides.map(s => ['Hip','Thigh','Knee','Shin','Ankle'].map(n=>s+n)),
  planted: sides.flatMap(s => ['Boot','Sole','Ankle'].map(n=>s+n)),
  loop: Object.keys(scene.parts), substeps:10, toleranceMm:0.5
})
console.log(audit.sampleCount, audit.results.slice(0,4))
for (const kind of ['link','planted','loop'])
  console.log(kind, Math.max(...audit.results.filter(r=>r.kind===kind).map(r=>r.maxErrorMm)))
assert(audit.passed && audit.sampleCount === 481 && audit.duration === 2)
writeFileSync(file('result.json'), JSON.stringify(scene,null,2)+'\n')
writeFileSync(file('result.glb'), bytes)
