// Pass a trusted, independently built studio directory as the reference.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { evaluate } from '../../src/scene.ts'
import { openPhysics } from '../../src/physics.ts'
import { foldScene } from '../../examples/fold.ts'
import { layersScene } from '../../examples/layers.ts'

if (!process.argv[2]) throw Error('Pass a built reference studio checkout')
const previous = await import(pathToFileURL(resolve(process.argv[2], 'src/physics.ts')).href)
for (const scene of [foldScene(), layersScene()]) {
  const frame = evaluate(scene)
  const layers = Object.keys(scene.physics.cloth)
  const a = await openPhysics(frame)
  const b = await previous.openPhysics(frame)
  const ticks = 240
  try {
    for (let tick = 1; tick <= ticks; tick++) {
      a.step()
      b.step()
      const label = scene.name + ' at tick ' + tick
      assert.deepEqual(a.contacts(), b.contacts(), label)
      assert.deepEqual(a.clothState(), b.clothState(), label)
      for (const layer of layers)
        assert.deepEqual(a.clothPositions(layer), b.clothPositions(layer), label + ' ' + layer)
    }
  } finally {
    a.free()
    b.free()
  }
  const runs = [
    { open: openPhysics, ms: [] },
    { open: previous.openPhysics, ms: [] },
  ]
  for (let round = 0; round < 6; round++) {
    for (const run of runs.reverse()) {
      const world = await run.open(frame)
      try {
        const start = performance.now()
        for (let i = 0; i < ticks; i++) world.step()
        if (round) run.ms.push(performance.now() - start)
      } finally {
        world.free()
      }
    }
  }
  const [currentMs, previousMs] = runs.map((r) => r.ms.sort((a, b) => a - b)[2])
  console.log(JSON.stringify({ name: scene.name, ticks, layers, currentMs, previousMs }))
}
