// export AGENTIC3D_HOME=$(mktemp -d)
// node --import tsx generate.mjs
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { animateChains, auditGlbMotion, evaluate, glb } from '../../../src/sdk.js'

const file = name => new URL(name, import.meta.url)
const scene = JSON.parse(readFileSync(file('start.json')))
const fps = 24
const body = scene.animation.tracks.find(t => t.target === 'parts.body.position')
// Scale each half of the original eased trajectory about the standing pose.
const replacementBodyTrack = {
  ...body,
  keys: body.keys.map(({ time, value: [x, y, z] }) => {
    const [shift, drop] = time < 1 ? [36, 54] : [24, 30]
    return { time, value: [x * shift / 30, y, 200 + (z - 200) * drop / 42] }
  })
}
const sides = ['left', 'right']
const chains = sides.map(side => ['Hip','Thigh','Knee','Shin','Ankle'].map(p => side + p))
const checks = {
  planted: sides.flatMap(side => ['Boot','Sole','Ankle'].map(p => side + p)),
  loop: Object.keys(scene.parts),
  substeps: 20,
  toleranceMm: 0.5
}
const { changes, audit } = await animateChains(scene, {
  tracks: [replacementBodyTrack],
  chains: chains.map(parts => ({ parts, bend: [0,-1,0] })),
  fps, ...checks
})
assert(audit.passed)
const result = { ...scene, ...changes }
writeFileSync(file('result.json'), JSON.stringify(result, null, 2) + '\n')
const frame = evaluate(JSON.parse(readFileSync(file('result.json'))))
writeFileSync(file('result.glb'), await glb(frame, { motion: { fps }, shot: false }))
const bytes = readFileSync(file('result.glb'))
const report = await auditGlbMotion(bytes, { chains, ...checks })
assert(report.passed && report.duration === 2 && report.sampleCount === 961)
console.log(report.sampleCount, 'samples')
for (const kind of ['link','planted','loop']) {
  const rows = report.results.filter(r => r.kind === kind)
  console.log(kind, rows.length, rows.reduce((a,b) => a.maxErrorMm >= b.maxErrorMm ? a : b))
}
const doc = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
assert.equal(doc.animations.length, 1)
for (const sampler of doc.animations[0].samplers) {
  const input = doc.accessors[sampler.input]
  assert.equal(input.count, 49)
  const offset = 28 + bytes.readUInt32LE(12) + (doc.bufferViews[input.bufferView].byteOffset ?? 0) + (input.byteOffset ?? 0)
  for (let i = 0; i <= 48; i++) assert.equal(bytes.readFloatLE(offset + 4*i), Math.fround(i/fps))
}
