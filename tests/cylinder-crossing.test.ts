import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { evaluate } from '../src/scene.js'
import { simulate } from '../src/physics.js'
import { cylinderEntry } from '../src/physics/cylinder-crossing.js'
import graze from '../examples/glancing.json' with { type: 'json' }

function fixture(shape: string, position: number[], velocity = [36, 0, 0]) {
  const { parts, physics } = graze
  return {
    ...graze,
    parts: {
      left: { ...parts.left, shape, position, rotation: [0, 0, 0] },
      right: { ...parts.right, shape: 'cylinder', rotation: [0, 0, 0] },
    },
    physics: {
      ...physics,
      bodies: {
        left: { ...physics.bodies.left, shape, velocity, angularVelocity: [0, 0, 0] },
        right: { ...physics.bodies.right, shape: 'cylinder' },
      },
    },
  }
}
function run(scene: ReturnType<typeof fixture>, impact = true) {
  return simulate(evaluate(scene), 1, 1, {
    profile: true,
    impact,
    stop: { kind: 'contact', phase: 'begin', pair: ['left', 'right'] },
    observe: ['left'],
  })
}
function close(actual: number, expected: number, eps = 1e-6) {
  assert.ok(Math.abs(actual - expected) < eps, actual + ' expected ' + expected)
}
test('rim and side grazes use different circular cross sections, including a tilted post', async () => {
  for (const [z, r] of [
    [0, 2],
    [1.6, 1.8],
  ])
    for (const angle of [0, 51]) {
      const rotate = (p: number[]) =>
        new Vector3(...p).applyAxisAngle(new Vector3(1, 0, 0), (angle * Math.PI) / 180).toArray()
      const y = r - 0.001
      const scene = fixture('sphere', rotate([-0.15, y, z]))
      scene.parts.right.rotation = [angle, 0, 0]
      const hit = await run(scene)
      assert.equal(hit.profile!.diagnostics!.sphereSplits, 1)
      // The free path hits the exact surface. The impact probe reports
      // the earlier entrance into the manifold's contact tolerance.
      const entry = cylinderEntry(
        new Vector3(-0.15, y, z),
        new Vector3(0.3, 0, 0),
        new Vector3(),
        1,
        1,
        1,
      )
      close(entry!, (0.15 - Math.sqrt(r * r - y * y)) / 0.3, 1e-11)
      const expanded = 1 + Math.sqrt((1 + 1e-8) ** 2 - Math.max(0, z - 1) ** 2)
      close(hit.impact!.seconds, (0.15 - Math.sqrt(expanded ** 2 - y * y)) / 36, 1e-11)
      close(new Vector3(...hit.frames[1].motion!.left.velocityMmS).length(), 36)
      assert.deepEqual(hit.frames, (await run(scene, false)).frames)
      scene.parts.left.position = rotate([-0.15, r + 0.001, z])
      assert.ok(!(await run(scene)).impact)
    }
})
test('a parabolic turnaround can graze the flat cylinder cap', async () => {
  const scene = fixture('sphere', [0, 0, 2.005], [0, 0, -4.8])
  scene.physics.gravity = [0, 0, 1152]
  const hit = await run(scene)
  close(hit.impact!.fraction, (1 - Math.sqrt(0.5)) / 2)
  assert.equal(hit.profile!.diagnostics!.sphereSplits, 1)
})
test('parallel spinning cylinders split at the first side contact', async () => {
  const scene = fixture('cylinder', [-0.15, 1.999, 0])
  scene.physics.bodies.left.angularVelocity = [0, 0, 1]
  const hit = await run(scene)
  assert.equal(hit.profile!.diagnostics!.cylinderSplits, 1)
  close(hit.impact!.fraction, (0.15 - Math.sqrt((2 + 2e-8) ** 2 - 1.999 ** 2)) / 0.3, 1e-9)
  assert.deepEqual(hit.frames, (await run(scene, false)).frames)
})
test('a box sweeps its corner past a cylinder along each box axis', async () => {
  for (const rotation of [
    [0, 0, 0],
    [90, 0, 0],
    [0, 90, 0],
  ]) {
    const a = 1 + 0.999 / Math.sqrt(2),
      b = 0.15 / Math.sqrt(2)
    const scene = fixture('box', [a - b, a + b, 0], [36 / Math.sqrt(2), -36 / Math.sqrt(2), 0])
    scene.parts.left.rotation = rotation
    const hit = await run(scene)
    assert.equal(hit.profile!.diagnostics!.cylinderSplits, 1)
    close(hit.impact!.fraction, (0.15 - Math.sqrt(1 - 0.999 ** 2)) / 0.3)
    assert.deepEqual(hit.frames, (await run(scene, false)).frames)
  }
})
test('layer exclusions and disabled CCD suppress the cylinder sweep', async () => {
  for (const override of [{ ccd: false }, { collidesWith: [] }]) {
    const scene = fixture('sphere', [-0.15, 1.999, 0])
    Object.assign(scene.physics.bodies.left, override)
    assert.ok(!(await run(scene)).impact)
  }
})

test('opposing sphere and cylinder movers preserve momentum in either pair order', async () => {
  for (const reverse of [false, true]) {
    const scene = fixture('sphere', [-0.15, 1.999, 0], [18, 0, 0])
    const { left, right } = scene.physics.bodies
    Object.assign(right, { type: 'dynamic', velocity: [-18, 0, 0], mass: 1, ccd: true })
    left.ccd = false
    if (reverse) scene.physics.bodies = { right, left }
    const hit = await simulate(evaluate(scene), 1, 1, { profile: true, observe: ['left', 'right'] })
    assert.equal(hit.profile!.diagnostics!.sphereSplits, 1)
    const motion = hit.frames[1].motion!
    assert.ok(motion.left.velocityMmS[1] > 0)
    for (const [i, value] of motion.left.velocityMmS.entries())
      close(value + motion.right.velocityMmS[i], 0, 1e-10)
  }
})

test('skew cylinder rims cross between separated endpoints in either ordering', async () => {
  for (const reverse of [false, true]) {
    const scene = fixture('cylinder', [1.999, 0.9, 1.1], [0, 24, -24])
    scene.parts[reverse ? 'right' : 'left'].rotation = [90, 0, 0]
    if (reverse) {
      scene.parts.left.position = [-1.999, -0.9, -1.1]
      scene.physics.bodies.left.velocity = [0, -24, 24]
    }
    const hit = await run(scene)
    assert.equal(hit.profile!.diagnostics!.cylinderSplits, 1)
    // Each excess past a cap costs tan(pi/64) in common-normal reach.
    const expected = (0.1 - 0.001 / Math.tan(Math.PI / 64)) / 0.2
    close(hit.impact!.fraction, expected, 3e-6)
    assert.deepEqual(hit.frames, (await run(scene, false)).frames)
    scene.parts.left.position[0] = reverse ? -2.001 : 2.001
    assert.ok(!(await run(scene)).impact)
  }
})
test('skew cylinder sides catch accelerated turnarounds and ignore axial spin', async () => {
  const scene = fixture('cylinder', [2.005, 0, 0], [-4.8, 0, 0])
  scene.parts.left.rotation = [38, 0, 0]
  const angle = (38 * Math.PI) / 180
  scene.physics.bodies.left.angularVelocity = [0, -Math.sin(angle), Math.cos(angle)]
  scene.physics.gravity = [1152, 0, 0]
  const hit = await run(scene)
  assert.equal(hit.profile!.diagnostics!.cylinderSplits, 1)
  close(hit.impact!.fraction, (1 - Math.sqrt(0.5)) / 2, 2e-6)
})

test('oblique box grazes a cylinder at a vertex or clipped edge in either ordering', async () => {
  const y = Math.SQRT2 + 0.999 / Math.sqrt(2),
    x = 1 + 0.999 / Math.sqrt(2),
    d = 0.15 / Math.sqrt(2)
  // Above the cap the 45-degree edge shifts the projected corner
  // inwards by the excess height. Compensate to keep the same path.
  for (const z of [0, 1.4, -1.4])
    for (const reverse of [false, true]) {
      const scene = fixture(
        'box',
        [x - d, y + d - Math.max(0, Math.abs(z) - 1), z],
        [36 / Math.sqrt(2), -36 / Math.sqrt(2), 0],
      )
      scene.parts.left.rotation = [45, 0, 0]
      if (reverse) {
        scene.parts.left.shape = scene.physics.bodies.left.shape = 'cylinder'
        scene.parts.right.shape = scene.physics.bodies.right.shape = 'box'
        scene.parts.right.rotation = [45, 0, 0]
        scene.parts.left.rotation = [0, 0, 0]
      }
      const hit = await run(scene)
      assert.equal(hit.profile!.diagnostics!.cylinderSplits, 1)
      close(hit.impact!.fraction, (0.15 - Math.sqrt(1 - 0.999 ** 2)) / 0.3, 1e-6)
      assert.deepEqual(hit.frames, (await run(scene, false)).frames)
      scene.parts.left.position[1] += 0.002
      assert.ok(!(await run(scene)).impact)
    }
})

test('a tilted box reaches a flat cap on a parabolic turnaround', async () => {
  const scene = fixture('box', [0, 0, 1 + Math.SQRT2 + 0.005], [0, 0, -4.8])
  scene.parts.left.rotation = [45, 0, 0]
  scene.physics.gravity = [0, 0, 1152]
  const hit = await run(scene)
  assert.equal(hit.profile!.diagnostics!.cylinderSplits, 1)
  close(hit.impact!.fraction, (1 - Math.sqrt(0.5)) / 2, 2e-6)
})
