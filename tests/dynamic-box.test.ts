import assert from 'node:assert/strict'
import test from 'node:test'
import example from '../examples/physics.json' with { type: 'json' }
import { openPhysics, simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

const dynamic = { type: 'dynamic', shape: 'box', mass: 1, friction: 0.6, restitution: 0 }
const fixed = { type: 'fixed', shape: 'box', friction: 0.6, restitution: 0 }
const gravity = [0, 0, -600]

function box(x: number, z: number, dimensions = [10, 10, 10]) {
  return { shape: 'box', material: 'brass', position: [x, 0, z], dimensions }
}

const floor = box(0, -1, [200, 80, 2])

function scene(parts: object, bodies: object, acceleration = [0, 0, 0], animation?: object) {
  return evaluate({
    ...example,
    parts,
    animation,
    physics: { backend: 'native', dt: 1 / 120, gravity: acceleration, bodies },
  })
}

function near(actual: number, expected: number, tolerance: number) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${expected} ± ${tolerance}, got ${actual}`,
  )
}

test('native falling box settles flat at its half-height without drifting', async () => {
  const frame = scene(
    { floor, crate: box(0, 20, [16, 12, 6]) },
    { floor: fixed, crate: dynamic },
    gravity,
  )
  const { frames } = await simulate(frame, 600, 120)
  for (const {
    transforms: { crate },
  } of frames.slice(1)) {
    near(crate[12], 0, 0.3)
    near(crate[13], 0, 0.3)
    near(crate[14], 3, 0.15)
    near(crate[10] / Math.hypot(crate[8], crate[9], crate[10]), 1, 0.005)
  }
})

test('native stack supports the upper box for several seconds', async () => {
  const frame = scene(
    { floor, lower: box(0, 5), upper: box(0, 16) },
    { floor: fixed, lower: dynamic, upper: dynamic },
    gravity,
  )
  const { frames } = await simulate(frame, 480, 120)
  for (const {
    transforms: { lower, upper },
  } of frames.slice(1)) {
    near(lower[14], 5, 0.2)
    near(upper[14] - lower[14], 10, 0.3)
    for (const body of [lower, upper]) {
      near(body[12], 0, 0.5)
      near(body[13], 0, 0.5)
    }
  }
})

test('native box slides freely on a smooth floor and slows on a rough floor', async () => {
  async function slide(friction: number) {
    const frame = scene(
      { floor, crate: box(0, 3, [16, 12, 6]) },
      { floor: { ...fixed, friction }, crate: { ...dynamic, friction } },
      gravity,
    )
    const world = await openPhysics(frame)
    try {
      world.impulse('crate', [60, 0, 0])
      for (let i = 0; i < 120; i++) world.step()
      const { crate } = world.transforms()
      near(crate[14], 3, 0.2)
      return crate[12]
    } finally {
      world.free()
    }
  }
  near(await slide(0), 60, 1)
  const distance = await slide(0.4)
  assert.ok(distance > 1 && distance < 20, `rough slide travelled ${distance} mm`)
})

test('native sphere striking above the box centerline in Y produces clockwise spin', async () => {
  const frame = scene(
    { ball: { ...box(-12, 0, [4, 4, 4]), shape: 'sphere', position: [-12, 3, 0] }, crate: box(0, 0) },
    {
      ball: { ...dynamic, shape: 'sphere', friction: 0, velocity: [120, 0, 0] },
      crate: { ...dynamic, friction: 0 },
    },
  )
  const { frames } = await simulate(frame, 18, 1)
  assert.ok(frames.some(({ contacts }) => contacts.some(([a, b]) => a === 'ball' && b === 'crate')))
  const yaw = (m: number[]) => Math.atan2(m[1], m[0])
  const { crate } = frames[18].transforms
  assert.ok(crate[12] > 1)
  assert.ok(yaw(crate) < yaw(frames[10].transforms.crate) - 0.08)
})

test('native box rides a rising kinematic platform', async () => {
  const frame = scene(
    { platform: floor, crate: box(0, 5) },
    { platform: { ...fixed, type: 'kinematic' }, crate: dynamic },
    gravity,
    {
      duration: 1,
      tracks: [
        {
          target: 'parts.platform.position',
          keys: [
            { time: 0, value: [0, 0, -1] },
            { time: 1, value: [0, 0, 19] },
          ],
        },
      ],
    },
  )
  const { frames } = await simulate(frame, 120, 30)
  for (const {
    step,
    transforms: { platform, crate },
  } of frames.slice(1)) {
    near(platform[14], -1 + step / 6, 0.01)
    near(crate[14] - platform[14], 6, 0.4)
  }
})

test('native head-on elastic impact transfers velocity between equal boxes', async () => {
  const elastic = { ...dynamic, restitution: 1, friction: 0 }
  const frame = scene(
    { left: box(-16, 0), right: box(0, 0) },
    { left: { ...elastic, velocity: [120, 0, 0] }, right: elastic },
  )
  const { frames } = await simulate(frame, 24, 1)
  assert.ok(frames.some(({ contacts }) => contacts.some(([a, b]) => a === 'left' && b === 'right')))
  // Measure ten ticks after separation, allowing for variation in the impact tick.
  const before = frames[14].transforms
  const after = frames[24].transforms
  near(after.left[12] - before.left[12], 0, 1.5)
  near(after.right[12] - before.right[12], 10, 1.5)
})

test('native box CCD stops a fast box at a thin wall within one tick', async () => {
  const frame = scene(
    { crate: box(-5, 0, [2, 2, 2]), wall: box(0, 0, [0.1, 20, 20]) },
    { crate: { ...dynamic, ccd: true, velocity: [2400, 0, 0] }, wall: fixed },
  )
  const { frames } = await simulate(frame, 2, 1)
  near(frames[1].transforms.crate[12], -1.05, 0.25)
  assert.ok(frames[2].transforms.crate[12] < -0.8)
  assert.ok(frames.some(({ contacts }) => contacts.some(([a, b]) => a === 'crate' && b === 'wall')))
})

test('an inclined box tumbles onto the deck, then settles with a flat face down', async () => {
  const frame = scene(
    { floor, crate: { ...box(0, 24, [12, 10, 6]), rotation: [11, 29, 15] } },
    { floor: fixed, crate: dynamic },
    gravity,
  )
  const { frames } = await simulate(frame, 600, 120)
  const { crate } = frames.at(-1)!.transforms
  const extent = (Math.abs(crate[2]) + Math.abs(crate[6]) + Math.abs(crate[10])) / 2
  near(crate[14], extent, 0.05)
  near(Math.abs(crate[10]), 6, 0.1)
  assert.ok(frames.at(-1)!.contacts.length)
})

test('native box rests on a cylinder cap', async () => {
  const frame = scene(
    { post: { ...box(0, -5, [36, 36, 10]), shape: 'cylinder' }, crate: box(0, 18) },
    { post: { ...fixed, shape: 'cylinder' }, crate: dynamic },
    gravity,
  )
  const { frames } = await simulate(frame, 240, 120)
  const { crate } = frames.at(-1)!.transforms
  near(crate[14], 5, 0.04)
  near(crate[12], 0, 0.04)
  assert.deepEqual(frames.at(-1)!.contacts, [['crate', 'post']])
})
test('separated box misses a cylinder corner while the side stops a sliding box', async () => {
  const post = { ...box(0, 0, [20, 20, 10]), shape: 'cylinder' }
  const frame = scene(
    {
      post,
      crate: { ...box(-20, 0, [2, 2, 2]) },
      corner: { ...box(0, 0, [2, 2, 2]), position: [9, 9, 0] },
    },
    {
      post: { ...fixed, shape: 'cylinder' },
      crate: { ...dynamic, velocity: [120, 0, 0] },
      corner: dynamic,
    },
  )
  const { frames } = await simulate(frame, 24, 1)
  near(frames.at(-1)!.transforms.crate[12], -11, 0.1)
  assert.ok(frames.every((f) => !f.contacts.some((pair) => pair.includes('corner'))))
})

test('five offset boxes stay stacked for five seconds at standard gravity', async () => {
  const parts: Record<string, unknown> = { floor },
    bodies: Record<string, unknown> = { floor: fixed }
  for (let i = 0; i < 5; i++) {
    parts['cube' + i] = box(i * 0.25, 5 + 10 * i)
    bodies['cube' + i] = dynamic
  }
  const { frames } = await simulate(scene(parts, bodies, [0, 0, -9810]), 600, 120)
  for (const { transforms } of frames) {
    for (let i = 0; i < 5; i++) {
      const m = transforms['cube' + i]
      near(m[12], i * 0.25, 0.01)
      near(m[13], 0, 0.01)
      near(m[14], 5 + 10 * i, 0.05)
    }
  }
})

test('the chain reaction reaches the last tile and settles on the board in both solvers', async () => {
  const { default: cascade } = await import('../examples/cascade.json', { with: { type: 'json' } })
  for (const backend of ['native', 'rapier']) {
    const frame = evaluate({ ...cascade, physics: { ...cascade.physics, backend } })
    const { frames } = await simulate(frame, 480, 60)
    const last = frames.at(-1)!.transforms.tile9
    near(frames[1].transforms.tile9[14], 9.5, 0.01)
    assert.ok(frames[1].transforms.tile0[8] > 8)
    near(last[14], 1.5, 0.2)
    near(last[12], frames.at(-2)!.transforms.tile9[12], 0.2)
    for (let i = 0; i < 10; i++) assert.ok(frames[4].transforms['tile' + i][8] > 16)
  }
})
