import assert from 'node:assert/strict'
import test from 'node:test'
import example from '../examples/physics.json' with { type: 'json' }
import { openPhysics, simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

const dynamic = { type: 'dynamic', shape: 'cylinder', mass: 1, friction: 0.6, restitution: 0 }
const elastic = { ...dynamic, friction: 0, restitution: 1 }
const fixed = { type: 'fixed', shape: 'box', friction: 0.6, restitution: 0 }
const gravity = [0, 0, -600]
const floor = { shape: 'box', material: 'brass', position: [0, 0, -1], dimensions: [200, 80, 2] }

function cylinder(x: number, z: number, diameter = 10, height = 16) {
  return {
    shape: 'cylinder',
    material: 'brass',
    position: [x, 0, z],
    dimensions: [diameter, diameter, height],
  }
}

function ball(position: number[]) {
  return { shape: 'sphere', material: 'brass', position, dimensions: [4, 4, 4] }
}

function scene(parts: object, bodies: object, acceleration = [0, 0, 0]) {
  return evaluate({
    ...example,
    parts,
    animation: undefined,
    physics: { backend: 'native', dt: 1 / 120, gravity: acceleration, bodies },
  })
}

function near(actual: number, expected: number, tolerance: number) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${expected} ± ${tolerance}, got ${actual}`,
  )
}

function upright(m: number[], z: number) {
  near(m[14], z, 0.25)
  near(Math.hypot(m[12], m[13]), 0, 0.6)
  near(m[10] / Math.hypot(m[8], m[9], m[10]), 1, 0.005)
}

test('native upright cylinder lands on its cap and stays upright', async () => {
  const frame = scene({ floor, post: cylinder(0, 24) }, { floor: fixed, post: dynamic }, gravity)
  const { frames } = await simulate(frame, 480, 60)
  for (const { transforms } of frames.slice(2)) upright(transforms.post, 8)
})

test('native stacked discs settle cap to cap without sliding apart', async () => {
  const frame = scene(
    { floor, lower: cylinder(0, 2, 16, 4), upper: cylinder(0, 9, 16, 4) },
    { floor: fixed, lower: dynamic, upper: dynamic },
    gravity,
  )
  const { frames } = await simulate(frame, 480, 60)
  for (const {
    transforms: { lower, upper },
  } of frames.slice(2)) {
    upright(lower, 2)
    upright(upper, 6)
    near(upper[14] - lower[14], 4, 0.2)
  }
})

test('native horizontal cylinder develops rolling motion on a rough floor', async () => {
  const frame = scene(
    { floor, roller: { ...cylinder(0, 5), rotation: [90, 0, 0] } },
    { floor: fixed, roller: dynamic },
    gravity,
  )
  const world = await openPhysics(frame)
  try {
    world.impulse('roller', [60, 0, 0])
    for (let i = 0; i < 30; i++) world.step()
    const start = world.transforms().roller
    const angle = (m: number[]) => Math.atan2(-m[2], m[0])
    const initialAngle = angle(start)
    const initialX = start[12]
    for (let i = 0; i < 24; i++) world.step()
    const end = world.transforms().roller
    near(end[14], 5, 0.25)
    near(end[13], 0, 0.5)
    // A solid cylinder should roll at about 2/3 of its initial speed after slipping.
    const distance = end[12] - initialX
    near(distance, 8, 2)
    const turn = angle(end) - initialAngle
    near(5 * Math.atan2(Math.sin(turn), Math.cos(turn)), distance, 1)
  } finally {
    world.free()
  }
})

test('native sphere transfers velocity along the curved side normal of a dynamic cylinder', async () => {
  // Aim through the center along (0.6, 0.8) to distinguish a circular side from a box.
  const frame = scene(
    { ball: ball([-9, -12, 0]), post: cylinder(0, 0) },
    { ball: { ...elastic, shape: 'sphere', velocity: [72, 96, 0] }, post: elastic },
  )
  const { frames } = await simulate(frame, 24, 1)
  assert.ok(frames.some(({ contacts }) => contacts.length))
  const before = frames[14].transforms
  const after = frames[24].transforms
  near(after.post[12] - before.post[12], 6, 1)
  near(after.post[13] - before.post[13], 8, 1)
  near(Math.hypot(after.ball[12] - before.ball[12], after.ball[13] - before.ball[13]), 0, 1.5)
})

for (const orientation of ['parallel', 'perpendicular']) {
  test(`native ${orientation} cylinders exchange velocity in a centered side impact`, async () => {
    const rotation = orientation === 'parallel' ? [0, 0, 0] : [90, 0, 0]
    const frame = scene(
      { left: cylinder(-18, 0), right: { ...cylinder(0, 0), rotation } },
      { left: { ...elastic, velocity: [120, 0, 0] }, right: elastic },
    )
    const { frames } = await simulate(frame, 24, 1)
    const impact = frames.find(({ contacts }) => contacts.length)
    assert.ok(impact)
    near(impact.step, 8, 1)
    const before = frames[14].transforms
    const after = frames[24].transforms
    near(after.left[12] - before.left[12], 0, 1.5)
    near(after.right[12] - before.right[12], 10, 1.5)
    near(after.right[13], 0, 0.5)
    near(after.right[14], 0, 0.5)
  })
}

test('native off-center sphere impact transfers angular momentum to a cylinder', async () => {
  const frame = scene(
    { ball: ball([-15, 0, 4]), post: cylinder(0, 0) },
    { ball: { ...elastic, shape: 'sphere', velocity: [120, 0, 0] }, post: elastic },
  )
  const { frames } = await simulate(frame, 24, 1)
  assert.ok(frames.some(({ contacts }) => contacts.length))
  // A +X impulse above the center produces +Y spin. Measure after separation.
  const tilt = (m: number[]) => Math.atan2(m[8], m[10])
  const before = frames[14].transforms.post
  const after = frames[24].transforms.post
  const travel = after[12] - before[12]
  assert.ok(travel > 4)
  // I_y / mass = (3r² + h²) / 12 for a solid cylinder.
  const inertiaPerMass = (3 * 5 ** 2 + 16 ** 2) / 12
  near(tilt(after) - tilt(before), (4 * travel) / inertiaPerMass, 0.2)
})

for (const friction of [0, 0.8]) {
  test('incline acceleration and rotation with friction ' + friction, async () => {
    const angle = (17 * Math.PI) / 180,
      s = Math.sin(angle),
      c = Math.cos(angle)
    const frame = scene(
      {
        ramp: { ...floor, rotation: [0, 17, 0], position: [-s, 0, -c] },
        wheel: { ...cylinder(0, 0), rotation: [-90, 0, 0], position: [5 * s, 0, 5 * c] },
      },
      { ramp: { ...fixed, friction }, wheel: { ...dynamic, friction } },
      gravity,
    )
    const { frames } = await simulate(frame, 96, 1)
    const accel = 600 * s * (friction ? 2 / 3 : 1)
    for (const {
      step,
      transforms: { wheel },
    } of frames) {
      const distance = 0.5 * accel * (step / 120) ** 2
      near(wheel[12] * c - wheel[14] * s, distance, 0.002)
      near(wheel[12] * s + wheel[14] * c, 5, 0.002)
      near(wheel[0] / 10, friction ? Math.cos(distance / 5) : 1, 0.001)
    }
  })
}
test('a tall cylinder tips onto its side and stays on the floor', async () => {
  const frame = scene(
    { floor, roller: { ...cylinder(0, 20, 8, 24), rotation: [0, 55, 0] } },
    { floor: fixed, roller: dynamic },
    gravity,
  )
  const { frames } = await simulate(frame, 240, 60)
  const end = frames.at(-1)!.transforms.roller
  near(end[14], 4, 0.15)
  near(end[10], 0, 0.3)
})

test('a moving box strikes a cylinder regardless of pair order', async () => {
  const run = async (name: string) => {
    const frame = scene(
      { [name]: { ...floor, dimensions: [4, 12, 10], position: [-12, 0, 0] }, wheel: cylinder(0, 0) },
      { [name]: { ...elastic, shape: 'box', velocity: [60, 0, 0] }, wheel: elastic },
    )
    const result = await simulate(frame, 30, 5)
    return result.frames.at(-1)!.transforms.wheel
  }
  const left = await run('crate'),
    right = await run('zbox')
  assert.ok(left[12] > 8)
  for (let i = 0; i < 16; i++) near(left[i], right[i], 1e-6)
})
