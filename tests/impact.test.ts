import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, freezeSimulation, openStudio, sceneSchema } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import example from '../examples/physics.json' with { type: 'json' }

const stop = {
  kind: 'contact' as const,
  phase: 'begin' as const,
  pair: ['marble', 'tray'] as [string, string],
}
function close(actual: number, expected: number, eps = 1e-6) {
  assert.ok(Math.abs(actual - expected) < eps, actual + ' differs from ' + expected)
}

test('isolated ballistic impact preserves playback and captures the touching surfaces', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: 1,
    label: 'Drop',
    scene: sceneSchema.parse(example),
  })
  const args = { revision, backend: 'native' as const, steps: 60, stride: 1, stop, observe: ['marble'] }
  const regular = await studio.call('simulate', { ...args, capture: true })
  const measured = await studio.call('simulate', { ...args, capture: 'impact' })
  assert.deepEqual(measured.frames, regular.frames)
  assert.deepEqual(measured.peaks, regular.peaks)
  assert.deepEqual(measured.breakpoint, regular.breakpoint)
  const hit = measured.impact!
  const expected = Math.sqrt((2 * 44) / 9810)
  close(hit.seconds, expected, 1e-9)
  close(hit.fraction, expected * 120 - 11)
  close(hit.normal[2], 1)
  close(hit.points[0][2], 0)
  close(hit.points[0][0], -40 + 260 * expected)
  const pair = { first: 'marble', second: 'tray' }
  const gap = await studio.call('surface_gap', { ...measured.capture!, ...pair })
  close(gap.distance, 0)
  assert.ok((await studio.call('surface_gap', { ...regular.capture!, ...pair })).distance > 2)
  const reverse = await studio.call('simulate', {
    ...args,
    capture: 'impact',
    stop: { ...stop, pair: ['tray', 'marble'] },
  })
  close(reverse.impact!.normal[2], -1)
  close(reverse.impact!.seconds, hit.seconds)
  const miss = await studio.call('simulate', { ...args, steps: 2, capture: 'impact' })
  assert.equal(miss.impact, null)
  assert.equal(miss.capture, undefined)
  await assert.rejects(
    studio.call('simulate', { ...args, backend: 'rapier', capture: 'impact' }),
    /requires native/,
  )
  await assert.rejects(
    studio.call('simulate', { ...args, stop: { ...stop, phase: 'end' }, capture: 'impact' }),
    /contact begin/,
  )
  await assert.rejects(
    studio.call('sample', { revision, simulation: { ...measured.capture!.simulation, tick: 1 } }),
    /No native impact/,
  )
})

for (const type of ['dynamic', 'kinematic'] as const) {
  test('impact samples ' + type + ' obstacle, child and stage at one fractional time', async () => {
    const frame = evaluate({
      ...example,
      parts: {
        marble: { ...example.parts.marble, position: [0, 0, 0] },
        tray: { ...example.parts.tray, dimensions: [8, 20, 20], position: [-29.8, 0, 0] },
        marker: { ...example.parts.stop, parent: 'tray', position: [0, 0, 13] },
      },
      physics: {
        backend: 'native',
        gravity: [0, 0, 0],
        dt: 0.01,
        bodies: {
          marble: { type: 'dynamic', shape: 'sphere', velocity: [-50, 0, 0] },
          tray: { type, shape: 'box', ...(type === 'dynamic' ? { velocity: [100, 0, 0] } : {}) },
        },
      },
      animation: {
        duration: 1,
        tracks: [
          {
            target: 'exposure',
            keys: [
              { time: 0, value: 0 },
              { time: 1, value: 1 },
            ],
          },
          ...(type === 'kinematic'
            ? [
                {
                  target: 'parts.tray.position',
                  keys: [
                    { time: 0, value: [-29.8, 0, 0] },
                    { time: 1, value: [70.2, 0, 0] },
                  ],
                },
              ]
            : []),
        ],
      },
    })
    const result = await simulate(frame, 30, 30, { stop, impact: true })
    const expected = 19.8 / 150
    close(result.impact!.seconds, expected)
    const still = await freezeSimulation(frame.scene, {
      tick: result.breakpoint!.tick,
      impactPair: stop.pair,
    })
    close(still.exposure, expected)
    close(still.parts!.tray.position[0], -29.8 + 100 * expected)
    close(still.parts!.marker.position[0], still.parts!.tray.position[0])
    close(still.parts!.marble.position[0], -50 * expected)
  })
}
test('filtered bodies never produce an impact', async () => {
  const frame = evaluate({
    ...example,
    physics: {
      backend: 'native',
      bodies: {
        ...example.physics.bodies,
        marble: { ...example.physics.bodies.marble, collidesWith: [] },
      },
    },
  })
  const result = await simulate(frame, 20, 20, { stop, impact: true })
  assert.equal(result.impact, null)
  assert.equal(result.breakpoint, null)
})
