// From studio: AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/sway/repeat/generate.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { auditGlbMotion, evaluate, fitExcursion, glb } from '../../../src/sdk.ts'
import { rotatingLoads, supportCheck } from '../loads.mjs'

const path = (name) => new URL(name, import.meta.url)
const scene = JSON.parse(await readFile(path('../agentic3d/result.json'), 'utf8'))
const sides = ['left', 'right']
const solve = sides.map((side) => ({
  parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((part) => side + part),
  bend: [0, -1, 0],
}))
const geometry = {
  planted: sides.flatMap((side) => ['Boot', 'Sole', 'Ankle'].map((part) => side + part)),
  loop: Object.keys(scene.parts),
  substeps: 10,
  toleranceMm: 0.5,
}
const { hz, ...checks } = supportCheck(rotatingLoads(scene.parts), 24)
const ratio = 0.65
const fit = await fitExcursion(scene, {
  object: 'body',
  controls: ['parts.body.position'],
  reference: { start: 0, end: 1 },
  window: { start: 1, end: 2 },
  ratio,
  fade: 0,
  maxAttempts: 2,
  smooth: true,
  motion: { fps: 72 },
  solve,
  geometry,
  support: { ...checks, rates: [hz, 48, 120, 240] },
})
assert(fit.passed, JSON.stringify(fit.trials))
console.table(fit.trials.at(-1).observations)
const result = { ...scene, ...fit.changes }
const track = (target) => result.animation.tracks.find((t) => t.target === target)
const rest = scene.parts.body.position
for (const original of scene.animation.tracks) {
  const edited = track(original.target)
  if (original.target === 'parts.head.rotation') {
    assert.deepEqual(edited, original)
    continue
  }
  for (const [i, key] of original.keys.entries()) {
    const sample = edited.keys[i * 3]
    assert.equal(sample.time, key.time)
    if (key.time <= 1) assert.deepEqual(sample.value, key.value)
    else if (original.target === 'parts.body.position') {
      key.value.forEach((v, axis) => {
        const expected = rest[axis] + ratio * (v - rest[axis])
        assert(Math.abs(sample.value[axis] - expected) < 1e-8)
      })
    }
  }
}

// The hip and ankle both have zero Y offset at rest.
for (const side of sides) {
  const knees = track('parts.' + side + 'Knee.position').keys
  for (const [i, body] of track('parts.body.position').keys.entries()) {
    const forward = body.value[1] / 2 - knees[i].value[1]
    assert(i % 72 === 0 ? Math.abs(forward) < 1e-8 : forward > 0)
  }
}

const bytes = await glb(evaluate(result), fit.options)
assert.equal(createHash('sha256').update(bytes).digest('hex'), fit.sha256)
const audit = await auditGlbMotion(bytes, { ...geometry, chains: solve.map((c) => c.parts) })
assert(audit.passed)
console.table(
  audit.results.filter((r) => r.kind === 'link' || r.kind === 'planted'),
  ['object', 'maxErrorMm', 'failures'],
)
await writeFile(path('result.json'), JSON.stringify(result, null, 2) + '\n')
await writeFile(path('result.glb'), bytes)
