import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Vector3 } from 'three'
import { evaluate } from '../src/scene.js'
import { simulate } from '../src/physics.js'
import source from '../examples/glancing.json' with { type: 'json' }

const dt = source.physics.dt
function fixture(
  rotation: boolean,
  shape: string,
  gap: number,
  dynamic = 'sphere',
  phase = 0,
  ccd = true,
) {
  const offset = 4
  const { left, right } = source.parts
  const scene = evaluate({
    ...source,
    parts: {
      left: { ...left, position: rotation ? [offset + gap, 0, 0] : [offset, gap, 0] },
      right: { ...right, shape: 'box' },
    },
    physics: {
      ...source.physics,
      bodies: {
        left: { ...source.physics.bodies.left, shape: dynamic, ccd, velocity: [0, 0, 0] },
        right: { ...source.physics.bodies.right, type: 'kinematic', shape },
      },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: rotation ? 'parts.right.rotation' : 'parts.right.position',
          keys: [
            { time: 0, value: rotation ? [0, 0, phase - 1] : [-0.15, 0, 0] },
            { time: dt, value: rotation ? [0, 0, phase + 1] : [0.15, 0, 0] },
          ],
        },
      ],
    },
  })
  // Move the local mesh, leaving the animation pivot at the origin.
  const mesh = scene.model.meshes[scene.model.objects.right.mesh]
  mesh.positions = mesh.positions.map((x, i) => (i % 3 === 0 ? x + offset / 2 : x))
  return scene
}
function run(frame: ReturnType<typeof fixture>, impact = true) {
  return simulate(frame, 1, 1, {
    profile: true,
    impact,
    observe: ['left'],
    stop: { kind: 'contact', phase: 'begin', pair: ['left', 'right'] },
  })
}
test('translated offset collider catches a grazing sphere', async () => {
  const frame = fixture(false, 'sphere', 1.999)
  const hit = await run(frame)
  assert.equal(hit.profile!.diagnostics!.sphereSplits, 1)
  const expected = (0.15 - Math.sqrt((2 + 1e-8) ** 2 - 1.999 ** 2)) / 0.3
  assert.ok(Math.abs(hit.impact!.fraction - expected) < 1e-8)
  assert.deepEqual(hit.frames, (await run(frame, false)).frames)
})
for (const shape of ['sphere', 'cylinder'])
  test('rotating offset ' + shape + ' catches a graze on the arc', async () => {
    const gap = 1.9997
    const frame = fixture(true, shape, gap)
    const hit = await run(frame)
    assert.equal(hit.profile!.diagnostics!.sphereSplits, 1)
    const angle = Math.acos((16 + (4 + gap) ** 2 - (2 + 1e-8) ** 2) / (8 * (4 + gap)))
    const expected = (1 - (angle * 180) / Math.PI) / 2
    assert.ok(Math.abs(hit.impact!.fraction - expected) < 1e-7)
    // Restitution one gives twice the surface speed along the normal.
    const contact = Math.acos((16 + (4 + gap) ** 2 - 4) / (8 * (4 + gap)))
    const omega = Math.PI / 90 / dt
    const speed = 4 * (4 + gap) * omega * Math.sin(contact)
    assert.ok(Math.abs(new Vector3(...hit.frames[1].motion!.left.velocityMmS).length() - speed) < 1e-7)
    assert.deepEqual(hit.frames, (await run(frame, false)).frames)
    assert.ok(!(await run(fixture(true, shape, 2.0001))).impact)
  })

test('the outer corner of an offset rotating box contacts a stationary sphere', async () => {
  const r = Math.sqrt(26)
  const x = r + 1 - 0.0002
  const phase = (-Math.atan(1 / 5) * 180) / Math.PI
  const frame = fixture(true, 'box', x - 4, 'sphere', phase)
  const hit = await run(frame)
  assert.equal(hit.profile!.diagnostics!.sphereSplits, 1)
  const angle = Math.acos((r * r + x * x - (1 + 1e-8) ** 2) / (2 * r * x))
  assert.ok(Math.abs(hit.impact!.fraction - (1 - (angle * 180) / Math.PI) / 2) < 1e-7)
  assert.deepEqual(hit.frames, (await run(frame, false)).frames)
  const off = await run(fixture(true, 'box', x - 4, 'sphere', phase, false))
  assert.ok(!off.impact)
})
test('driven sphere arc reaches a dynamic box face and rejects the outer near miss', async () => {
  const hit = await run(fixture(true, 'sphere', 1.9997, 'box'))
  assert.equal(hit.profile!.diagnostics!.sphereSplits, 1)
  const angle = Math.acos((4 - 0.0003 - 1e-8) / 4)
  assert.ok(Math.abs(hit.impact!.fraction - (1 - (angle * 180) / Math.PI) / 2) < 1e-7)
  assert.ok(!(await run(fixture(true, 'sphere', 2.0001, 'box'))).impact)
})
