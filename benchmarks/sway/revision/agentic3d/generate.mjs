import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { Vector3, Euler, Quaternion } from 'three'
import { NodeIO } from '@gltf-transform/core'
import { evaluate, glb, auditGlbMotion } from '../../../../src/sdk.js'

const scene = JSON.parse(readFileSync('start.json', 'utf8'))
const tracks = new Map(scene.animation.tracks.map((t) => [t.target, t.keys]))
const sides = ['left', 'right']
const up = new Vector3(0, 0, 1)
const L = 60
const fps = 24
const body = tracks.get('parts.body.position')
for (const [i, key] of body.entries()) {
  function set(path, v) {
    tracks.get('parts.' + path)[i].value = v.toArray().map((n) => +n.toFixed(9))
  }
  // Preserve the source sway and fore-aft easing. Ease shortening with
  // sin^4 so knee flexion approaches zero smoothly at full extension.
  const [travel, low] = key.time < 1 ? [-36, 146] : [24, 170]
  const s = Math.sin(Math.PI * (key.time % 1))
  const x = travel * s ** 3,
    y = 12 * s ** 4
  const shortest = Math.hypot(travel, 12, low - 80)
  const reach = 2 * L - (2 * L - shortest) * s ** 4
  const center = new Vector3(x, y, 80 + Math.sqrt(reach ** 2 - x * x - y * y))
  set('body.position', center)
  for (const side of sides) {
    const ankle = new Vector3(...scene.parts[side + 'Ankle'].position)
    const hip = center.clone().add(new Vector3(...scene.parts[side + 'Hip'].position))
    const axis = hip.clone().sub(ankle).normalize()
    const forward = new Vector3(0, -1, 0).projectOnPlane(axis).normalize()
    const knee = ankle
      .clone()
      .lerp(hip, 0.5)
      .addScaledVector(forward, Math.sqrt(L * L - reach ** 2 / 4))
    set(side + 'Knee.position', knee)
    for (const [name, a, b] of [
      ['Shin', ankle, knee],
      ['Thigh', knee, hip],
    ]) {
      set(side + name + '.position', a.clone().lerp(b, 0.5))
      const q = new Quaternion().setFromUnitVectors(up, b.clone().sub(a).normalize())
      const { x, y, z } = new Euler().setFromQuaternion(q)
      set(side + name + '.rotation', new Vector3(x, y, z).multiplyScalar(180 / Math.PI))
    }
  }
}

const bytes = await glb(evaluate(scene), { motion: { fps }, shot: false })
const root = (await new NodeIO().readBinary(bytes)).getRoot()
assert.equal(root.listAnimations().length, 1)
const clip = root.listAnimations()[0]
for (const sampler of clip.listSamplers()) {
  const times = sampler.getInput().getArray()
  assert.equal(times.length, 49)
  times.forEach((t, i) => assert.equal(t, Math.fround(i / fps)))
}
const output = (node, path) =>
  clip
    .listChannels()
    .find((c) => c.getTargetNode().getName() === node && c.getTargetPath() === path)
    .getSampler()
    .getOutput()
const positions = output('body pivot', 'translation')
const turns = output('head pivot', 'rotation')
const neutral = [0, 0, 200]
const targets = [neutral, [-36, 12, 146], neutral, [24, 12, 170], neutral]
targets.forEach((target, j) => assert.deepEqual(positions.getElement(j * 12, []), target))
for (const [i, key] of tracks.get('parts.head.rotation').entries()) {
  const [x, y, z, w] = turns.getElement(i, [])
  assert.ok(x === 0 && y === 0 && Math.abs((360 * Math.atan2(z, w)) / Math.PI - key.value[2]) < 1e-5)
  if (i % 12 === 0) assert.equal(key.value[2], [0, -20, 0, 20, 0][i / 12])
}
const audit = await auditGlbMotion(bytes, {
  chains: sides.map((side) => ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((n) => side + n)),
  planted: sides.flatMap((side) => ['Boot', 'Sole', 'Ankle'].map((n) => side + n)),
  loop: Object.keys(scene.parts),
  substeps: 10,
  toleranceMm: 0.5,
})
for (const r of audit.results) if (r.kind === 'link' || r.maxErrorMm) console.log(r)
assert.ok(audit.passed)
assert.equal(audit.sampleCount, 481)
console.log(audit.sampleCount, audit.duration, audit.sha256)
writeFileSync('result.json', JSON.stringify(scene, null, 2) + '\n')
writeFileSync('result.glb', bytes)
