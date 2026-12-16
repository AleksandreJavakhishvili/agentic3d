// From this directory: export AGENTIC3D_HOME=$(mktemp -d) && node --import tsx generate.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { animateChains, evaluate, glb, auditGlbMotion } from '../../../src/sdk.js'
import { NodeIO } from '@gltf-transform/core'

const scene = JSON.parse(readFileSync('start.json','utf8'))
const fps = 24
const sides = ['left', 'right']
const chains = sides.map(side => ['Hip','Thigh','Knee','Shin','Ankle'].map(part => side + part))
const planted = sides.flatMap(side => ['Boot','Sole','Ankle'].map(part => side + part))
const checks = { planted, loop: Object.keys(scene.parts), substeps: 20, toleranceMm: 0.5 }

// Scale each half of the original eased trajectory around the standing pose.
const body = scene.animation.tracks.find(t => t.target === 'parts.body.position')
const replacementBodyTrack = {
  ...body,
  keys: body.keys.map(({ time, value: [x,y,z] }) => {
    const [reach, drop] = time < 1 ? [36,54] : [24,30]
    return { time, value: [x * reach / 30, y, 200 - (200-z) * drop / 42] }
  })
}
const { changes, audit } = await animateChains(scene, {
  ...checks, fps, tracks: [replacementBodyTrack],
  chains: chains.map(parts => ({ parts, bend: [0,-1,0] }))
})
assert.ok(audit.passed, JSON.stringify(audit.results.filter(r => r.failures)))
const result = { ...scene, ...changes }
const bytes = await glb(evaluate(result), { motion: { fps }, shot: false })
const report = await auditGlbMotion(bytes, { ...checks, chains })
assert.ok(report.passed)
for (const kind of ['link','planted','loop']) {
  const rows = report.results.filter(r => r.kind === kind)
  console.log(kind, Math.max(...rows.map(r => r.maxErrorMm)), 'mm')
}
console.log(report.sampleCount, 'samples')
const clips = (await new NodeIO().readBinary(bytes)).getRoot().listAnimations()
assert.equal(clips.length, 1)
for (const sampler of clips[0].listSamplers()) {
  const times = sampler.getInput().getArray()
  assert.equal(times.length, 49)
  times.forEach((t,i) => assert.ok(Math.abs(t-i/fps)<1e-6))
}
function output(name, path) {
  return clips[0].listChannels().find(c =>
    c.getTargetNode().getName() === name && c.getTargetPath() === path
  ).getSampler().getOutput()
}
const center = output('body pivot', 'translation')
const neutral = [0,0,200]
const targets = [neutral, [-36,12,146], neutral, [24,12,170], neutral]
targets.forEach((target,i) => assert.deepEqual(center.getElement(i*12,[]), target))
const turn = output('head pivot', 'rotation')
const originalHead = scene.animation.tracks.find(t => t.target === 'parts.head.rotation')
for (const {time, value} of originalHead.keys) {
  const [x,y,z,w] = turn.getElement(Math.round(time*fps),[])
  assert.ok(Math.hypot(x,y) < 1e-6)
  assert.ok(Math.abs(360*Math.atan2(z,w)/Math.PI - value[2]) < 1e-4)
}
for (const side of sides) {
  const knee = output(side+'Knee','translation')
  for (let i=0; i<=48; i++) assert.ok(knee.getElement(i,[])[1] <= 1e-6)
}
writeFileSync('result.json', JSON.stringify(result,null,2)+'\n')
writeFileSync('result.glb', bytes)
