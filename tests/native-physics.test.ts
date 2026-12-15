import { Quaternion, Vector3 } from 'three'
import { boxContact } from '../src/physics/box-contact.js'
import rolling from '../examples/rolling.json' with { type: 'json' }
import marbles from '../examples/marble-run.json' with { type: 'json' }
import assert from 'node:assert/strict'
import test from 'node:test'
import base from '../examples/physics.json' with { type: 'json' }
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'
function sphere(x: number, z = 4) {
  return { shape: 'sphere', dimensions: [2, 2, 2], position: [x, 0, z], material: 'brass' }
}
const dynamic = { shape: 'sphere', type: 'dynamic', mass: 1, restitution: 1, friction: 0 }
const fixed = { shape: 'box', type: 'fixed', restitution: 1, friction: 0 }
function setup(parts: object, bodies: object, gravity = [0, 0, 0]) {
  return evaluate({ ...base, parts, physics: { backend: 'native', dt: 1 / 120, bodies, gravity } })
}
test('equal spheres exchange momentum and replay identically', async () => {
  const frame = setup(
    { left: sphere(-3), right: sphere(0) },
    { left: { ...dynamic, velocity: [120, 0, 0] }, right: dynamic },
  )
  const initial = structuredClone(frame)
  const result = await simulate(frame, 4, 1)
  assert.deepEqual(result.frames[1].contacts, [['left', 'right']])
  const { left, right } = result.frames[4].transforms
  assert.ok(Math.abs(left[12] + 2) < 1e-8)
  assert.ok(Math.abs(right[12] - 3) < 1e-8)
  assert.deepEqual(frame, initial)
  assert.deepEqual(result, await simulate(frame, 4, 1))
})
test('unequal masses conserve momentum and elastic kinetic energy', async () => {
  const frame = setup(
    { light: sphere(-3), heavy: sphere(0) },
    { light: { ...dynamic, velocity: [120, 0, 0] }, heavy: { ...dynamic, mass: 3 } },
  )
  const result = await simulate(frame, 4, 1)
  const [prev, next] = result.frames.slice(-2).map((f) => f.transforms)
  const v = (id: string) => (next[id][12] - prev[id][12]) * 120
  assert.ok(Math.abs(v('light') + 3 * v('heavy') - 120) < 1e-7)
  assert.ok(Math.abs(v('light') ** 2 + 3 * v('heavy') ** 2 - 120 ** 2) < 1e-5)
})
test('adaptive subdivisions intercept a fast sphere and thin wall', async () => {
  const wall = { ...sphere(0), shape: 'box', dimensions: [0.01, 10, 10] }
  const frame = setup(
    { ball: sphere(-5), wall },
    { ball: { ...dynamic, velocity: [2400, 0, 0] }, wall: fixed },
  )
  const { frames } = await simulate(frame, 1, 1)
  assert.ok(Math.abs(frames[1].transforms.ball[12] + 17.01) < 1e-8)
  assert.deepEqual(frames[1].contacts, [['ball', 'wall']])
})
test('a sphere stays supported at rest for ten seconds', async () => {
  const surface = { ...sphere(0, -1), shape: 'box', dimensions: [50, 50, 2] }
  const frame = setup(
    { ball: sphere(0, 12), surface },
    { ball: { ...dynamic, restitution: 0 }, surface: { ...fixed, restitution: 0 } },
    [0, 0, -9810],
  )
  const result = await simulate(frame, 1200, 120)
  for (const state of result.frames.slice(1)) {
    assert.deepEqual(state.contacts, [['ball', 'surface']])
    assert.ok(Math.abs(state.transforms.ball[14] - 1) < 1e-8)
  }
})
test('does not silently approximate unsupported native bodies', () => {
  assert.throws(() => setup({ ball: sphere(0) }, { ball: { ...dynamic, shape: 'cone' } }), /shape/)
})

test('native profile audits unsampled collisions without changing motion', async () => {
  const frame = setup(
    { left: sphere(-3), right: sphere(0) },
    {
      left: { ...dynamic, velocity: [120, 8, 0], friction: 0.6 },
      right: { ...dynamic, mass: 3, friction: 0.6 },
    },
  )
  const result = await simulate(frame, 12, 12, { profile: true })
  const report = result.profile!.diagnostics!.impacts!
  assert.ok(report.checked > 0)
  assert.equal(report.momentumChecks, report.checked)
  assert.equal(report.violations, 0)
  assert.deepEqual(result.frames, (await simulate(frame, 12, 12)).frames)
})
test('simultaneous dynamic contacts share a closed momentum balance', async () => {
  const frame = setup(
    { left: sphere(-3), center: sphere(0), right: sphere(3) },
    {
      left: { ...dynamic, velocity: [120, 0, 0] },
      center: dynamic,
      right: { ...dynamic, velocity: [-120, 0, 0] },
    },
  )
  const result = await simulate(frame, 1, 1, { profile: true })
  const report = result.profile!.diagnostics!.impacts!
  assert.equal(report.coupled, 2)
  assert.equal(report.checked, 2)
  assert.equal(report.momentumChecks, 1)
  assert.equal(report.violations, 0)
})
test('runtime audit includes stationary targets and off-center rotation', async () => {
  const frame = setup(
    { ball: sphere(-3), block: { ...sphere(0, 4.5), shape: 'box' } },
    {
      ball: { ...dynamic, velocity: [120, 0, 0] },
      block: { ...dynamic, shape: 'box' },
    },
  )
  const result = await simulate(frame, 3, 3, { profile: true })
  const report = result.profile!.diagnostics!.impacts!
  assert.ok(report.checked > 0)
  assert.equal(report.violations, 0)
  const floor = setup(
    { ball: sphere(-3), wall: { ...sphere(0), shape: 'box' } },
    {
      ball: { ...dynamic, velocity: [120, 0, 0] },
      wall: fixed,
    },
  )
  const wall = (await simulate(floor, 3, 3, { profile: true })).profile!.diagnostics!.impacts!
  assert.ok(wall.checked > 0)
  assert.equal(wall.momentumChecks, 0)
  assert.equal(wall.violations, 0)
})

test('rotating anisotropic bodies pass the audit across 96 off-center approaches', async () => {
  for (let i = 0; i < 96; i++) {
    const frame = evaluate({
      ...base,
      parts: {
        marble: { ...base.parts.marble, position: [-17, (i % 7) - 3, (i % 5) - 2] },
        stop: {
          ...base.parts.stop,
          position: [0, 0, 0],
          rotation: [i * 11, i * 7, i * 3],
          dimensions: [10, 12, 18],
        },
      },
      physics: {
        backend: 'native',
        dt: 1 / 120,
        substeps: 1 + (i % 4),
        gravity: [0, 0, 0],
        bodies: {
          marble: { ...base.physics.bodies.marble, velocity: [320, 0, 0], friction: 0 },
          stop: {
            ...dynamic,
            shape: 'box',
            mass: 0.01 + i / 100,
            angularVelocity: [0, 1, 2],
            restitution: (i % 9) / 8,
          },
        },
      },
    })
    const report = (await simulate(frame, 12, 12, { profile: true })).profile!.diagnostics!.impacts!
    assert.ok(report.momentumChecks > 0, 'missing collision at case ' + i)
    assert.equal(report.violations, 0, JSON.stringify({ i, report }))
  }
})

test('rolling and marble examples satisfy coupled contact balances without changing replay', async () => {
  for (const scene of [rolling, marbles]) {
    const frame = evaluate({ ...scene, physics: { ...scene.physics, backend: 'native' } })
    const result = await simulate(frame, 120, 30, { profile: true })
    const report = result.profile!.diagnostics!.impacts!
    assert.ok(report.coupled > 0)
    if (scene === rolling) {
      assert.ok(report.multiPoint > 0)
      assert.ok(report.points >= report.multiPoint * 2)
    }
    assert.ok(report.bodyChecks > 0 && report.energyChecks > 0)
    assert.equal(report.violations, 0, JSON.stringify(report))
    assert.deepEqual(result.frames, (await simulate(frame, 120, 30)).frames)
  }
})

test('box separation passes retain the full contact axis and signed depth', () => {
  const shape = (x: number, angle: number) => ({
    position: new Vector3(x, 0.15, 0.25),
    orientation: new Quaternion().setFromAxisAngle(new Vector3(0.2, 0.4, 0.7).normalize(), angle),
    instance: { half: new Vector3(1, 1.25, 0.8) },
  })
  const a = shape(0, 0)
  for (const angle of [0, 0.01, 0.7, 1.57, 2.1])
    for (const x of [0, 1, 2, 2.00000001, 3, 5]) {
      const b = shape(x, angle)
      const full = boxContact(a, b)
      const depth = boxContact(a, b, false)
      if (!full) {
        assert.equal(depth, undefined)
        continue
      }
      assert.ok(full.points.length)
      assert.deepEqual(depth, { ...full, points: [] })
    }
})

test('isolated spheres roll without accumulated slip at different sizes and inclines', async () => {
  for (const [angle, radius] of [
    [6, 30],
    [-18, 70],
    [30, 140],
  ]) {
    const a = (angle * Math.PI) / 180,
      s = Math.sin(a),
      c = Math.cos(a)
    const frame = setup(
      {
        ball: {
          shape: 'sphere',
          material: 'brass',
          dimensions: [2 * radius, 2 * radius, 2 * radius],
          position: [radius * s, 0, radius * c],
        },
        support: {
          shape: 'box',
          material: 'slate',
          dimensions: [8000, 1000, 100],
          position: [-50 * s, 0, -50 * c],
          rotation: [0, angle, 0],
        },
      },
      {
        ball: { ...dynamic, friction: 1, restitution: 0 },
        support: { ...fixed, friction: 1, restitution: 0 },
      },
      [0, 0, -9810],
    )
    const result = await simulate(frame, 120, 1)
    for (const {
      step,
      transforms: { ball },
    } of result.frames) {
      const expected = (5 / 14) * 9810 * s * (step / 120) ** 2
      assert.ok(Math.abs(ball[12] * c - ball[14] * s - expected) < 1e-7)
      assert.ok(Math.abs(ball[12] * s + ball[14] * c - radius) < 1e-7)
      const rotation = Math.atan2(-ball[2], ball[0])
      assert.ok(Math.abs(Math.sin((rotation - expected / radius) / 2)) < 1e-8)
    }
  }
})
