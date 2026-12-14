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

for (const shape of ['box', 'cylinder'])
  test('rotating box corner reaches a dynamic ' + shape + ' between samples', async () => {
    const r = Math.sqrt(26)
    const phase = (-Math.atan(1 / 5) * 180) / Math.PI
    const x = r + 1 - 0.0002
    const frame = fixture(true, 'box', x - 4, shape, phase)
    const hit = await run(frame)
    assert.equal(hit.profile!.diagnostics![shape === 'box' ? 'boxSplits' : 'cylinderSplits'], 1)
    const angle =
      shape === 'box' ? Math.acos((x - 1 - 2e-8) / r) : Math.acos((r * r + x * x - 1) / (2 * r * x))
    assert.ok(Math.abs(hit.impact!.fraction - (1 - (angle * 180) / Math.PI) / 2) < 2e-6)
    assert.deepEqual(hit.frames, (await run(frame, false)).frames)
    assert.ok(!(await run(fixture(true, 'box', r + 1.0002 - 4, shape, phase))).impact)
  })
test('rotating offset cylinder grazes a dynamic box face', async () => {
  const hit = await run(fixture(true, 'cylinder', 1.9997, 'box'))
  assert.equal(hit.profile!.diagnostics!.cylinderSplits, 1)
  const angle = Math.acos((4 - 0.0003) / 4)
  assert.ok(Math.abs(hit.impact!.fraction - (1 - (angle * 180) / Math.PI) / 2) < 1e-5)
})
for (const shape of ['sphere', 'box', 'cylinder'])
  test('free box spinning about a principal axis grazes a fixed ' + shape, async () => {
    const r = Math.SQRT2
    const x = r + 1 - 0.0002
    const scene = evaluate({
      ...source,
      parts: {
        left: { ...source.parts.left, shape: 'box', position: [0, 0, 0], rotation: [0, 0, -46] },
        right: { ...source.parts.right, shape, position: [x, 0, 0] },
      },
      physics: {
        ...source.physics,
        bodies: {
          left: {
            ...source.physics.bodies.left,
            shape: 'box',
            velocity: [0, 0, 0],
            angularVelocity: [0, 0, Math.PI / 90 / dt],
          },
          right: { ...source.physics.bodies.right, shape },
        },
      },
    })
    const hit = await run(scene)
    assert.ok(hit.impact)
    const angle =
      shape === 'box'
        ? Math.acos((x - 1 - 2e-8) / r)
        : Math.acos((r * r + x * x - (1 + (shape === 'sphere' ? 1e-8 : 0)) ** 2) / (2 * r * x))
    assert.ok(Math.abs(hit.impact.fraction - (1 - (angle * 180) / Math.PI) / 2) < 2e-6)
    assert.deepEqual(hit.frames, (await run(scene, false)).frames)
  })

test('a spinning compound contacts on an orbiting child with stationary center of mass', async () => {
  const gap = 1.9997
  const { left, right } = source.parts
  const scene = evaluate({
    ...source,
    parts: {
      left: { ...left, position: [0, 0, 0], rotation: [0, 0, -1] },
      plus: { ...left, parent: 'left', position: [4, 0, 0] },
      minus: { ...left, parent: 'left', position: [-4, 0, 0] },
      right: { ...right, position: [4 + gap, 0, 0] },
    },
    physics: {
      ...source.physics,
      bodies: {
        ...source.physics.bodies,
        left: {
          ...source.physics.bodies.left,
          compound: { plus: 'sphere', minus: 'sphere' },
          velocity: [0, 0, 0],
          angularVelocity: [0, 0, Math.PI / 90 / dt],
        },
      },
    },
  })
  const hit = await run(scene)
  assert.equal(hit.profile!.diagnostics!.sphereSplits, 1)
  const angle = Math.acos((16 + (4 + gap) ** 2 - (2 + 1e-8) ** 2) / (8 * (4 + gap)))
  assert.ok(Math.abs(hit.impact!.fraction - (1 - (angle * 180) / Math.PI) / 2) < 1e-7)
  assert.ok(new Vector3(...hit.frames[1].motion!.left.velocityMmS).length() > 0)
  assert.deepEqual(hit.frames, (await run(scene, false)).frames)
})

for (const loaded of [false, true])
  test(
    loaded
      ? 'torque from rest sweeps a box corner through a sphere'
      : 'a tumbling asymmetric box catches a sphere between ticks',
    async () => {
      const x = Math.SQRT2 + 1 - 0.0002
      const turn = Math.PI / 90
      const force = ((2 / 3) * turn) / (dt * dt * 1000)
      const scene = evaluate({
        ...source,
        parts: {
          left: {
            ...source.parts.left,
            shape: 'box',
            dimensions: [2, 2, 3],
            rotation: [0, 0, -46],
            position: [0, 0, 0],
          },
          right: { ...source.parts.right, position: [x, 0, 0] },
        },
        physics: {
          ...source.physics,
          forces: loaded
            ? [-1, 1].map((sign) => ({
                target: 'left',
                start: 1,
                end: 1,
                space: 'local',
                at: { local: [sign, 0, 0] },
                newtons: [0, sign * force, 0],
              }))
            : [],
          bodies: {
            ...source.physics.bodies,
            left: {
              ...source.physics.bodies.left,
              shape: 'box',
              velocity: [0, 0, 0],
              angularVelocity: loaded ? [0, 0, 0] : [0.25, 0.4, turn / dt],
            },
          },
        },
      })
      const hit = await run(scene)
      assert.equal(hit.profile!.diagnostics!.sphereSplits, 1)
      if (loaded) {
        const angle = Math.acos((2 + x * x - (1 + 1e-8) ** 2) / (2 * Math.SQRT2 * x))
        const expected = Math.sqrt((1 - (angle * 180) / Math.PI) / 2)
        assert.ok(Math.abs(hit.impact!.fraction - expected) < 1e-7)
      }
      assert.deepEqual(hit.frames, (await run(scene, false)).frames)
    },
  )

test('co-rotating faces distinguish a narrow clearance from a shallow collision', async () => {
  const angle = Math.PI / 180
  const body = {
    ...source.physics.bodies.left,
    shape: 'box',
    angularVelocity: [0, 0, (2 * angle) / dt],
  }
  for (const gap of [1e-7, -1e-7]) {
    // Along the rotating normal the gap is (2+gap)cos(t) + t sin(t) - 2.
    // Double the tangential travel for the collision so both ends are clear.
    const travel = gap > 0 ? angle : 2 * angle
    const scene = evaluate({
      ...source,
      parts: {
        left: {
          ...source.parts.left,
          shape: 'box',
          rotation: [0, 0, -1],
          position: [2 + gap, -travel, 0],
        },
        right: { ...source.parts.right, shape: 'box', rotation: [0, 0, -1] },
      },
      physics: {
        ...source.physics,
        bodies: {
          left: { ...body, velocity: [0, (2 * travel) / dt, 0] },
          right: { ...body, velocity: [0, 0, 0] },
        },
      },
    })
    const hit = await run(scene)
    assert.equal(!!hit.impact, gap < 0)
    if (hit.impact) assert.ok(hit.impact.fraction > 0.48 && hit.impact.fraction < 0.5)
  }
})

test('parallel cylinder on a driven orbit clips another cylinder between poses', async () => {
  const gap = 1.9997
  const frame = fixture(true, 'cylinder', gap, 'cylinder')
  const hit = await run(frame)
  assert.equal(hit.profile!.diagnostics!.cylinderSplits, 1)
  const angle = Math.acos((16 + (4 + gap) ** 2 - (2 + 2e-8) ** 2) / (8 * (4 + gap)))
  assert.ok(Math.abs(hit.impact!.fraction - (1 - (angle * 180) / Math.PI) / 2) < 1e-7)
  assert.deepEqual(hit.frames, (await run(frame, false)).frames)
  assert.ok(!(await run(fixture(true, 'cylinder', 2.0001, 'cylinder'))).impact)
})

test('a tilted cylinder sweeps its cap rim across another cylinder side', async () => {
  for (const gap of [-0.0001, 0.0001]) {
    const scene = evaluate({
      ...source,
      parts: {
        left: { ...source.parts.left, shape: 'cylinder', position: [0, 0, 0], rotation: [0, 44, 0] },
        right: { ...source.parts.right, shape: 'cylinder', position: [1 + Math.SQRT2 + gap, 0, 0] },
      },
      physics: {
        ...source.physics,
        bodies: {
          left: {
            ...source.physics.bodies.left,
            shape: 'cylinder',
            velocity: [0, 0, 0],
            angularVelocity: [0, Math.PI / 90 / dt, 0],
          },
          right: { ...source.physics.bodies.right, shape: 'cylinder' },
        },
      },
    })
    const hit = await run(scene)
    assert.equal(hit.profile!.diagnostics!.cylinderSplits, gap < 0 ? 1 : 0)
    if (gap < 0) {
      const angle = Math.acos(1 + gap / Math.SQRT2)
      assert.ok(Math.abs(hit.impact!.fraction - (1 - (angle * 180) / Math.PI) / 2) < 0.0001)
      assert.deepEqual(hit.frames, (await run(scene, false)).frames)
    } else assert.ok(!hit.impact)
  }
})

test('crossing parallel axes checks the round contact inside a skew interval', async () => {
  // Halfway between prism vertices. Only the round model at parallel
  // alignment reaches the other cylinder during this small tilt.
  const phase = Math.PI / 64
  const scene = evaluate({
    ...source,
    parts: {
      left: { ...source.parts.left, shape: 'cylinder', position: [0, 0, 0], rotation: [-0.8, 0, 0] },
      right: {
        ...source.parts.right,
        shape: 'cylinder',
        position: [1.999 * Math.cos(phase), 1.999 * Math.sin(phase), 0],
      },
    },
    physics: {
      ...source.physics,
      bodies: {
        left: {
          ...source.physics.bodies.left,
          shape: 'cylinder',
          velocity: [0, 0, 0],
          angularVelocity: [Math.PI / 90 / dt, 0, 0],
        },
        right: { ...source.physics.bodies.right, shape: 'cylinder' },
      },
    },
  })
  const hit = await run(scene)
  assert.equal(hit.profile!.diagnostics!.cylinderSplits, 1)
  assert.ok(Math.abs(hit.impact!.fraction - (0.4 - (1e-8 * 90) / Math.PI)) < 1e-8)
})

test('a sparse cylinder scene reports every analytic rim hit and no near misses', async () => {
  const parts: Record<string, unknown> = {}
  const bodies: Record<string, unknown> = {}
  const expected: string[][] = []
  for (let i = 0; i < 33; i++) {
    const tilt = 'arm' + i,
      post = 'post' + i
    // Independent lanes are farther apart than the sum of bounding
    // radii. Only the X support at 45 degrees determines each hit.
    const y = ((i * 13) % 33) * 6
    const gap = i % 2 ? 0.00005 : -0.00005
    parts[tilt] = {
      ...source.parts.left,
      shape: 'cylinder',
      position: [0, y, 0],
      rotation: [0, 44 + 0.2 * ((i % 3) - 1), 0],
    }
    parts[post] = { ...source.parts.right, shape: 'cylinder', position: [1 + Math.SQRT2 + gap, y, 0] }
    bodies[tilt] = {
      ...source.physics.bodies.left,
      shape: 'cylinder',
      velocity: [0, 0, 0],
      angularVelocity: [0, Math.PI / 90 / dt, 0],
    }
    bodies[post] = { ...source.physics.bodies.right, shape: 'cylinder' }
    if (gap < 0) expected.push([tilt, post])
  }
  const result = await simulate(
    evaluate({ ...source, parts, physics: { ...source.physics, bodies } }),
    1,
    1,
  )
  assert.deepEqual(result.frames[1].contacts, expected.sort())
})
