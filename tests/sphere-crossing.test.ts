import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Quaternion, Vector3 } from 'three'
import { evaluate } from '../src/scene.js'
import { openPhysics, simulate } from '../src/physics.js'
import { boxPairEntry } from '../src/physics/box-contact.js'
import { boxEntry, sphereEntry } from '../src/physics/rigid-crossing.js'
import graze from '../examples/glancing.json' with { type: 'json' }

function fixture(y = 1.999) {
  const scene = structuredClone(graze)
  scene.parts.left.position[1] = y
  return scene
}
function run(scene: ReturnType<typeof fixture>, impact = true) {
  return simulate(evaluate(scene), 1, 1, {
    profile: true,
    impact,
    stop: { kind: 'contact', phase: 'begin', pair: ['left', 'right'] },
    observe: scene.physics.bodies.right.type === 'dynamic' ? ['left', 'right'] : ['left'],
  })
}
function close(actual: number, expected: number, eps = 1e-10) {
  assert.ok(Math.abs(actual - expected) < eps, actual + ' differs from ' + expected)
}
test('a hidden graze reflects at first touch and consumes the remaining time', async () => {
  const result = await run(fixture())
  assert.deepEqual(result.frames, (await run(fixture(), false)).frames)
  const diag = result.profile!.diagnostics!
  assert.equal(diag.sphereSplits, 1)
  assert.equal(diag.substeps, 2)
  const x = -Math.sqrt(4 - 1.999 ** 2)
  const seconds = (0.15 + x) / 36
  close(result.impact!.seconds, seconds, 1e-8)
  const m = result.frames[1].motion!.left
  for (const [axis, start] of [x, 1.999].entries()) {
    const speed = (axis === 0 ? 36 : 0) - 18 * x * start
    close(m.velocityMmS[axis], speed)
    close(m.centerMm[axis], start + speed * (result.dt - seconds))
  }
})
test('separated near misses, disabled CCD and layer exclusions skip subdivision', async () => {
  const off = fixture()
  off.physics.bodies.left.ccd = false
  const excluded = fixture()
  Object.assign(excluded.physics.bodies.right, { collidesWith: [] })
  for (const scene of [fixture(2.001), off, excluded]) {
    const r = await run(scene)
    assert.equal(r.profile!.diagnostics!.sphereSplits, 0)
    assert.deepEqual(r.frames[1].contacts, [])
    assert.ok(!r.impact)
  }
})
test('relative motion detects opposing movers and preserves total momentum', async () => {
  const scene = fixture()
  const { left, right } = scene.physics.bodies
  left.velocity = [18, 0, 0]
  Object.assign(right, { ...left, velocity: [-18, 0, 0], ccd: false })
  const r = await run(scene)
  const m = r.frames[1].motion!
  assert.ok(m.left.velocityMmS[1] > 1)
  for (let i = 0; i < 3; i++) close(m.left.velocityMmS[i] + m.right.velocityMmS[i], 0)
})
test('a ballistic turnaround can hit despite identical endpoints', async () => {
  const scene = fixture(2.005)
  scene.parts.left.position[0] = 0
  scene.physics.bodies.left.velocity = [0, -4.8, 0]
  scene.physics.gravity = [0, 1152, 0]
  const r = await run(scene)
  assert.equal(r.profile!.diagnostics!.sphereSplits, 1)
  close(r.impact!.fraction, (1 - Math.sqrt(0.5)) / 2, 1e-6)
})
test('rechecking remaining motion catches a later independent graze in a sparse world', async () => {
  const scene = fixture()
  for (let i = 1; i <= 32; i++) {
    for (const key of ['left', 'right'] as const) {
      const part = scene.parts[key]
      const name = key + i
      Object.assign(scene.parts, {
        [name]: {
          ...part,
          position: [
            part.position[0] - (key === 'left' ? 0.07 : 0),
            part.position[1] + (i > 1 && key === 'left' ? 1 : 0),
            i * 6,
          ],
        },
      })
      Object.assign(scene.physics.bodies, { [name]: scene.physics.bodies[key] })
    }
  }
  const r = await run(scene)
  assert.equal(r.profile!.diagnostics!.sphereSplits, 2)
  assert.equal(r.frames[1].contacts.length, 2)
})
test('two minima select the first entry', () => {
  close(
    sphereEntry(new Vector3(3, 0, 0), new Vector3(-16, 0, 0), new Vector3(16, 0, 0), 0.5)!,
    (1 - Math.sqrt(1 - (4 * 2.5) / 16)) / 2,
  )
})

function edgeFixture(clearance = 0.999, angle = 0, corner = false) {
  const scene = fixture()
  const z = new Vector3(0, 0, 1)
  const outward = new Vector3(1, 1, corner ? 1 : 0).normalize()
  const tangent = new Vector3(1, -1, 0).normalize()
  const center = new Vector3(1, 1, corner ? 1 : 0).addScaledVector(outward, clearance)
  const rotate = (v: Vector3) => v.applyAxisAngle(z, (angle * Math.PI) / 180).toArray()
  scene.parts.left.position = rotate(center.addScaledVector(tangent, -0.15))
  scene.physics.bodies.left.velocity = rotate(tangent.multiplyScalar(36))
  Object.assign(scene.parts.right, { shape: 'box', rotation: [0, 0, angle] })
  scene.physics.bodies.right.shape = 'box'
  return scene
}

test('hidden grazes of oriented box edges and corners match the circular section', async () => {
  for (const angle of [0, 31, 110])
    for (const corner of [false, true]) {
      const scene = edgeFixture(0.999, angle, corner)
      const result = await run(scene)
      assert.equal(result.profile!.diagnostics!.sphereSplits, 1)
      assert.deepEqual(result.frames, (await run(scene, false)).frames)
      close(result.impact!.seconds, (0.15 - Math.sqrt(1 - 0.999 ** 2)) / 36, 1e-8)
      close(new Vector3(...result.frames[1].motion!.left.velocityMmS).length(), 36, 1e-8)
      const miss = await run(edgeFixture(1.001, angle, corner))
      assert.equal(miss.profile!.diagnostics!.sphereSplits, 0)
      assert.ok(!miss.impact)
    }
})
test('a curved path can turn around above a box face between samples', async () => {
  const scene = edgeFixture()
  scene.parts.left.position = [0, 2.005, 0]
  scene.physics.bodies.left.velocity = [0, -4.8, 0]
  scene.physics.gravity = [0, 1152, 0]
  const r = await run(scene)
  assert.equal(r.profile!.diagnostics!.sphereSplits, 1)
  close(r.impact!.fraction, (1 - Math.sqrt(0.5)) / 2, 1e-6)
})
test('translating dynamic box can initiate CCD against a fixed sphere', async () => {
  const scene = edgeFixture(0.999, 32)
  const { left, right } = scene.physics.bodies
  Object.assign(right, { ...left, shape: 'box', velocity: left.velocity.map((v) => -v) })
  Object.assign(scene.physics.bodies, {
    left: { shape: 'sphere', type: 'fixed', friction: 0, restitution: 1 },
  })
  const result = await simulate(evaluate(scene), 1, 1, { profile: true, observe: ['right'] })
  assert.equal(result.profile!.diagnostics!.sphereSplits, 1)
  assert.equal(result.frames[1].contacts.length, 1)
  assert.ok(new Vector3(...result.frames[1].motion!.right.spinRadS).length() > 0)
})
test('CCD eligibility and mutual layers apply to box grazes', async () => {
  const off = edgeFixture()
  off.physics.bodies.left.ccd = false
  const excluded = edgeFixture()
  Object.assign(excluded.physics.bodies.right, { collidesWith: [] })
  for (const scene of [off, excluded]) {
    const r = await run(scene)
    assert.equal(r.profile!.diagnostics!.sphereSplits, 0)
    assert.ok(!r.impact)
  }
})

test('touching a face plane at the interval midpoint cannot erase a corner gap', () => {
  const entry = boxEntry(
    new Vector3(2, 1.8, 0),
    new Vector3(-4, 1, 0),
    new Vector3(4, 0, 0),
    1,
    new Vector3(1, 1, 1),
  )
  assert.equal(entry, undefined)
})

test('translating boxes find a short overlap between samples on rotated axes', async () => {
  for (const angle of [0, 38, 126]) {
    const scene = edgeFixture(0.999, angle)
    const rotate = (x: number, y: number) =>
      new Vector3(x, y, 0).applyAxisAngle(new Vector3(0, 0, 1), (angle * Math.PI) / 180).toArray()
    Object.assign(scene.parts.left, {
      shape: 'box',
      rotation: [0, 0, angle],
      position: rotate(1.94, 2.04),
    })
    Object.assign(scene.physics.bodies.left, { shape: 'box', velocity: rotate(12, -12) })
    const r = await run(scene)
    assert.equal(r.profile!.diagnostics!.boxSplits, 1)
    assert.equal(r.profile!.diagnostics!.sphereSplits, 0)
    close(r.impact!.fraction, 0.4, 1e-6)
    assert.deepEqual(r.frames, (await run(scene, false)).frames)
    scene.parts.left.position = rotate(1.97, 2.04)
    const miss = await run(scene)
    assert.equal(miss.profile!.diagnostics!.boxSplits, 0)
    assert.ok(!miss.impact)
  }
})
test('accelerated boxes separate again before the end of the step', async () => {
  const scene = edgeFixture()
  scene.parts.left.shape = scene.physics.bodies.left.shape = 'box'
  scene.parts.left.position = [0, 2.005, 0]
  scene.physics.bodies.left.velocity = [0, -4.8, 0]
  scene.physics.gravity = [0, 1152, 0]
  const r = await run(scene)
  assert.equal(r.profile!.diagnostics!.boxSplits, 1)
  close(r.impact!.fraction, (1 - Math.sqrt(0.5)) / 2, 1e-6)
})
test('a translating kinematic box can graze a stationary ball', async () => {
  const scene = edgeFixture(0.999, 23)
  scene.physics.bodies.right.type = 'kinematic'
  const dt = scene.physics.dt
  const end = scene.physics.bodies.left.velocity.map((x) => -x * dt)
  scene.physics.bodies.left.velocity = [0, 0, 0]
  Object.assign(scene, {
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.right.position',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: dt, value: end },
          ],
        },
      ],
    },
  })
  const result = await run(scene)
  assert.equal(result.profile!.diagnostics!.sphereSplits, 1)
  close(result.impact!.seconds, (0.15 - Math.sqrt(1 - 0.999 ** 2)) / 36, 1e-8)
  assert.ok(new Vector3(...result.frames[1].motion!.left.velocityMmS).length() > 1)
  for (const [i, x] of end.entries()) close(result.frames[1].transforms.right[12 + i], x)
})

test('swept boxes retain isolated tangencies and the second overlap interval', () => {
  const cube = (x: number, y: number) => ({
    position: new Vector3(x, y, 0),
    orientation: new Quaternion(),
    instance: { half: new Vector3(1, 1, 1) },
  })
  const target = cube(0, 0)
  close(boxPairEntry(cube(3, 0), target, new Vector3(-4, 0, 0), new Vector3(4, 0, 0))!, 0.5)
  const gap = 2 ** -25
  close(
    boxPairEntry(cube(2 + gap, 0), target, new Vector3(-4 * gap, 0, 0), new Vector3(4 * gap, 0, 0))!,
    0.5,
  )
  // X crosses the target twice. Y only reaches it after the turnaround.
  for (const swap of [false, true]) {
    const start = swap ? cube(-4, 3) : cube(3, -4)
    const v = swap ? new Vector3(4, -24, 0) : new Vector3(-24, 4, 0)
    const a = swap ? new Vector3(0, 24, 0) : new Vector3(24, 0, 0)
    close(boxPairEntry(start, target, v, a)!, 0.5 + Math.sqrt(1 / 24))
  }
})

test('resetting a live body repeats the hidden collision from its authored pose', async (t) => {
  const world = await openPhysics(evaluate(fixture()))
  t.after(() => world.free())
  world.step()
  const first = world.motion('left')
  assert.ok(first.velocityMmS[1] > 0)
  for (let n = 2; n <= 4; n++) {
    world.reset('left')
    world.step()
    assert.deepEqual(world.motion('left'), first)
    assert.equal(world.diagnostics()!.sphereSplits, n)
  }
})
