import assert from 'node:assert/strict'
import test from 'node:test'
import type { z } from 'zod'
import example from '../examples/physics.json' with { type: 'json' }
import { type physicsSchema, simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

type Body = z.input<typeof physicsSchema>['bodies'][string]
type XYZ = [number, number, number]

function instance(name: string, config: Body, position: XYZ, dimensions: XYZ) {
  return { name, config, part: { shape: config.shape, material: 'slate', position, dimensions } }
}

async function sample(instances: ReturnType<typeof instance>[], steps: number, stride = 1) {
  const parts = Object.fromEntries(instances.map(({ name, part }) => [name, part]))
  const bodies = Object.fromEntries(instances.map(({ name, config }) => [name, config]))
  const frame = evaluate({ ...example, parts, physics: { backend: 'rapier', dt: 1 / 240, bodies } })
  return (await simulate(frame, steps, stride)).frames
}

test('a falling sphere contacts the box once and separates on rebound', async () => {
  const frames = await sample(
    [
      instance('floor', { type: 'fixed', shape: 'box', restitution: 0.9 }, [0, 0, -5], [100, 100, 10]),
      instance('ball', { type: 'dynamic', shape: 'sphere', restitution: 0.9 }, [0, 0, 55], [10, 10, 10]),
    ],
    48,
  )
  const impact = frames.findIndex((frame) => frame.contacts.length > 0)
  assert.ok(impact > 0)
  assert.ok(Math.abs(frames[impact].transforms.ball[14] - 5) < 5)
  const separation = frames.findIndex((frame, i) => i > impact && !frame.contacts.length)
  assert.ok(separation > impact)
  for (const frame of frames.slice(impact, separation))
    assert.deepEqual(frame.contacts, [['ball', 'floor']])
  for (const frame of frames.slice(separation)) assert.deepEqual(frame.contacts, [])
  assert.ok(frames.at(-1)!.transforms.ball[14] > 25)
})

test('sliding friction stops a box while a frictionless box coasts', async () => {
  async function slide(friction: number) {
    return sample(
      [
        instance('floor', { type: 'fixed', shape: 'box', friction }, [0, 0, -5], [1000, 100, 10]),
        instance(
          'sled',
          { type: 'dynamic', shape: 'box', friction, velocity: [400, 0, 0] },
          [0, 0, 5],
          [40, 20, 10],
        ),
      ],
      120,
      60,
    )
  }
  const smooth = await slide(0)
  const rough = await slide(0.5)
  for (const frames of [smooth, rough]) {
    assert.deepEqual(frames.at(-1)!.contacts, [['floor', 'sled']])
    assert.ok(Math.abs(frames.at(-1)!.transforms.sled[14] - 5) < 0.25)
  }
  assert.ok(Math.abs(smooth.at(-1)!.transforms.sled[12] - 200) < 1)
  const stopped = rough.at(-1)!.transforms.sled[12]
  assert.ok(stopped > 10 && stopped < 25)
  assert.ok(Math.abs(stopped - rough[1].transforms.sled[12]) < 0.1)
})

test('distant bodies never appear in simultaneous contact pairs', async () => {
  const ball: Body = { type: 'dynamic', shape: 'sphere' }
  const frames = await sample(
    [
      instance('right', ball, [30, 0, 5], [10, 10, 10]),
      instance('floor', { type: 'fixed', shape: 'box' }, [0, 0, -5], [100, 100, 10]),
      instance('far', ball, [1000, 0, 5], [10, 10, 10]),
      instance('left', ball, [-30, 0, 5], [10, 10, 10]),
    ],
    240,
  )
  assert.deepEqual(frames[0].contacts, [])
  for (const frame of frames.slice(1))
    assert.deepEqual(frame.contacts, [
      ['floor', 'left'],
      ['floor', 'right'],
    ])
})

test('one second of free fall remains near the analytic trajectory in millimetres', async () => {
  const frames = await sample(
    [instance('ball', { type: 'dynamic', shape: 'sphere' }, [0, 0, 50], [12, 12, 12])],
    240,
    240,
  )
  assert.ok(Math.abs(frames[1].transforms.ball[14] + 4855) < 4)
})
