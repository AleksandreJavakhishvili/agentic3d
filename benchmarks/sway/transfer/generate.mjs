import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { animateChains, auditGlbSupport, auditGlbMotion, glb, evaluate } from '../../../src/sdk.ts'
import { rotatingLoads, supportCheck } from '../loads.mjs'

const file = (name) => new URL(name, import.meta.url)
const scene = JSON.parse(readFileSync(file('../agentic3d/result.json')))
const source = scene.animation.tracks
const sides = ['left', 'right']
const solve = sides.map((side) => ({
  parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((part) => side + part),
  bend: [0, -1, 0],
}))
const geometry = {
  planted: sides.flatMap((s) => ['Boot', 'Sole', 'Ankle'].map((p) => s + p)),
  loop: Object.keys(scene.parts),
  toleranceMm: 0.5,
  substeps: 10,
}
const { hz, ...check } = supportCheck(rotatingLoads(scene.parts), 24)
const rest = scene.parts.body.position
// Interpolate locally through the 24 Hz samples to avoid acceleration spikes.
// Extend across rest with odd lateral and even depth and height motion.
function position(frame) {
  const u = frame / 3
  const i = Math.floor(u)
  const times = Array.from({ length: 10 }, (_, j) => i + j - 4)
  const gain = u <= 24 ? 1 : 0.65
  return rest.map(
    (x, axis) =>
      x +
      gain *
        times.reduce((sum, t) => {
          const weight = times.reduce((w, b) => (b === t ? w : (w * (u - b)) / (t - b)), 1)
          const index = t < 0 ? -t : t > 48 ? 96 - t : t
          const sign = axis === 0 && index !== t ? -1 : 1
          return sum + sign * weight * (source[0].keys[index].value[axis] - x)
        }, 0),
  )
}
const fps = 72
const body = {
  ...source[0],
  keys: Array.from({ length: 145 }, (_, i) => ({ time: i / fps, value: position(i) })),
}
const result = await animateChains(scene, { fps, chains: solve, tracks: [body], ...geometry })
scene.animation = result.changes.animation

assert(result.passed)
const track = (target) => scene.animation.tracks.find((t) => t.target === target)
assert.deepEqual(track('parts.head.rotation'), source[1])
// Keep authored rounding at every original first-second pose.
for (const original of source) {
  if (original.target === 'parts.head.rotation') continue
  const output = track(original.target)
  original.keys.forEach(({ time, value }, i) => {
    if (time > 1 && original.target !== 'parts.body.position') return
    const key = output.keys[3 * i]
    assert.equal(key.time, time)
    const expected = time <= 1 ? value : value.map((v, j) => rest[j] + 0.65 * (v - rest[j]))
    assert(
      expected.every((v, j) => Math.abs(v - key.value[j]) < 1e-6),
      original.target + ' at ' + time,
    )
    key.value = expected
  })
}
for (const side of sides) {
  const knees = track('parts.' + side + 'Knee.position').keys
  for (const { value } of knees) assert(value[1] <= 1e-8)
}
const bytes = await glb(evaluate(scene), { shot: false, motion: { fps } })
const audit = await auditGlbMotion(bytes, { ...geometry, chains: solve.map((c) => c.parts) })
assert(audit.passed && audit.duration === 2 && audit.sampleCount === 1441)
for (const kind of ['link', 'planted', 'loop']) {
  console.log(
    kind,
    'max error (mm)',
    Math.max(...audit.results.filter((r) => r.kind === kind).map((r) => r.maxErrorMm)),
  )
}
for (const rate of [hz, 48, 120, 240]) {
  const r = await auditGlbSupport(bytes, { ...check, hz: rate })
  const minimum = Math.min(...r.timeline.map((t) => t.marginMm))
  console.log(rate, 'Hz minimum margin (mm)', minimum)
  assert(r.passed && minimum >= 2)
}
writeFileSync(file('result.json'), JSON.stringify(scene, null, 2) + '\n')
writeFileSync(file('result.glb'), bytes)
