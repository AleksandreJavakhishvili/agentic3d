// Run from studio with AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/encore/gesture/agentic3d/generate.mts
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { evaluate, fitExcursion, glb, auditGlbMotion } from '../../../../src/sdk.ts'

const file = (name: string) => new URL(name, import.meta.url)
const source = JSON.parse(readFileSync(file('../../repeat/agentic3d/scene.json'), 'utf8'))
const controls = ['armR', 'elbowR', 'handR'].map((name) => 'parts.' + name + '.rotation')
const reference = { start: 0, end: 1 }
const window = { start: 1, end: 2 }
const tip = { object: 'tip', vertex: 'center', axis: 'z' } as const
// Fade the gain at both joins, retaining the authored timing and wrist follow-through.
const fit = await fitExcursion(source, {
  ...tip,
  reference,
  window,
  controls,
  ratio: 0.54,
  tolerance: 0.0003,
  fade: 0.2,
  motion: { fps: 60, duration: 2 },
})
console.log(fit.trials)
assert(fit.passed && fit.changes)
const scene = structuredClone(source)
for (const track of scene.animation.tracks) {
  if (!controls.includes(track.target)) continue
  const fitted = fit.changes.animation.tracks.find((t) => t.target === track.target)!
  track.keys.forEach((key: { time: number; value: number[] }, i: number) => {
    if (key.time > 1 && key.time < 2) key.value = fitted.keys[i].value as number[]
  })
}
const project = JSON.stringify(scene, null, 2) + '\n'
const bytes = await glb(evaluate(JSON.parse(project)), fit.options)
const audit = await auditGlbMotion(bytes, {
  excursions: [reference, window].map((interval) => ({
    ...tip,
    ...interval,
    minMm: 0,
    maxMm: 1e6,
  })),
})
const [first, second] = audit.results.map((r) => r.excursionMm!)
console.log({ first, second, ratio: second / first })
assert(audit.passed && Math.abs(second / first - 0.54) <= 0.015)
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
async function channels(data: Uint8Array) {
  const clips = (await io.readBinary(data)).getRoot().listAnimations()
  assert.equal(clips.length, 1)
  return new Map(
    clips[0].listChannels().map((channel) => {
      const sampler = channel.getSampler()!
      const times = sampler.getInput()!.getArray()!
      assert.equal(times.length, 121)
      times.forEach((t, i) => assert(Math.abs(t - i / 60) < 1e-6))
      const name = channel.getTargetNode()!.getName() + '.' + channel.getTargetPath()
      return [name, Array.from(sampler.getOutput()!.getArray()!)] as const
    }),
  )
}
const original = await channels(await glb(evaluate(source), fit.options))
const edited = await channels(bytes)
assert.deepEqual([...edited.keys()], [...original.keys()])
for (const [name, values] of edited) {
  const before = original.get(name)!
  const size = values.length / 121
  assert.deepEqual(values.slice(0, 61 * size), before.slice(0, 61 * size))
  assert.deepEqual(values.slice(-size), before.slice(-size))
  const start = values.slice(0, size)
  const end = values.slice(-size)
  // Opposite quaternion signs encode the same orientation.
  const sign = size === 4 && start.reduce((dot, v, i) => dot + v * end[i], 0) < 0 ? -1 : 1
  assert(
    start.every((v, i) => Math.abs(v - sign * end[i]) < 1e-6),
    name,
  )
  if (values.some((v, i) => v !== before[i])) {
    assert(
      controls.some((c) => name === c.slice(6).replace('.rotation', ' pivot.rotation')),
      name,
    )
    console.log('Changed', name)
  }
}
writeFileSync(file('scene.json'), project)
writeFileSync(file('result.glb'), bytes)
