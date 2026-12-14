import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import { evaluate } from '../src/scene.js'
import { simulate } from '../src/physics.js'
import { sphereEntry } from '../src/physics/sphere-crossing.js'
import stress from '../examples/contact-stress.json' with { type: 'json' }

function fixture(y = 1.999) {
  const left = { ...stress.physics.bodies.left, velocity: [36, 0, 0], ccd: true }
  return {
    ...stress,
    parts: {
      left: { ...stress.parts.left, position: [-0.15, y, 0] },
      right: { ...stress.parts.right, position: [0, 0, 0] },
    },
    physics: {
      ...stress.physics,
      substeps: 1,
      bodies: { left, right: { type: 'fixed', shape: 'sphere', friction: 0, restitution: 1 } },
    },
  }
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
