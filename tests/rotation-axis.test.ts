import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openPhysics } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import source from '../examples/glancing.json' with { type: 'json' }

function rotor(backend: string, rotationAxis: string, angularVelocity = [0, 0, 0], compound = false) {
  const box = {
    ...source.parts.left,
    shape: 'box',
    dimensions: [2, 4, 6],
    position: [0, 0, 0],
    rotation: [0, 45, 0],
  }
  return evaluate({
    ...source,
    parts: {
      a: box,
      ...(compound ? { b: { ...box, parent: 'a', rotation: [0, 0, 0], position: [4, 0, 0] } } : {}),
    },
    physics: {
      backend,
      gravity: [0, 0, 0],
      bodies: {
        a: {
          type: 'dynamic',
          shape: 'box',
          mass: 3,
          rotationAxis,
          angularVelocity,
          ...(compound ? { compound: { b: 'box' } } : {}),
        },
      },
    },
  })
}
function near(actual: number[], expected: number[], tolerance = 1e-4) {
  assert.ok(
    actual.every((v, i) => Math.abs(v - expected[i]) < tolerance),
    actual + ' vs ' + expected,
  )
}

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' uses inertia around the selected world axis for tilted rotors and compounds',
    async (t) => {
      for (const compound of [false, true]) {
        const w = await openPhysics(rotor(backend, 'z', [0, 0, 0], compound))
        t.after(() => w.free())
        // Principal moments 13 and 5 project to 9 at 45 degrees.
        // Two equal halves at distance sqrt(2) from the Z axis add 6.
        const load = compound ? 15 : 9
        const start = w.motion('a')
        const [x, y, z] = start.centerMm
        w.impulse('a', [0, load, 0], { world: [x + 1, y, z + 1] })
        near(w.motion('a').spinRadS, [0, 0, 1])
        const freeSpin = w.motion('a').spinRadS[2]
        for (let i = 0; i < 1200; i++) w.step()
        near(w.motion('a').spinRadS, [0, 0, freeSpin], 1e-10)
        near(w.motion('a').velocityMmS, [0, load / 3, 0])
        w.reset('a')
        near(w.motion('a').spinRadS, [0, 0, 0])
        near(w.motion('a').orientation, start.orientation)
      }
    },
  )
  test(backend + ' locked rotation preserves translation under off-center loads', async (t) => {
    const w = await openPhysics(rotor(backend, 'locked'))
    t.after(() => w.free())
    const initial = w.motion('a')
    w.force({ target: 'a', space: 'world', newtons: [0.003, 0, 0], at: { local: [0, 1, 1] }, ticks: 60 })
    for (let i = 0; i < 60; i++) w.step()
    near(w.motion('a').spinRadS, [0, 0, 0])
    near(w.motion('a').orientation, initial.orientation)
    near(w.motion('a').velocityMmS, [0.5, 0, 0])
  })
  test(backend + ' rejects initial spin outside the allowed axis', () => {
    assert.throws(() => rotor(backend, 'x', [0, 2, 0]), /violates rotationAxis/)
    assert.throws(() => rotor(backend, 'locked', [1, 0, 0]), /violates rotationAxis/)
  })
  test(backend + ' rotor accepts sustained axial torque', async (t) => {
    const w = await openPhysics(rotor(backend, 'y'))
    t.after(() => w.free())
    w.force({
      target: 'a',
      space: 'world',
      newtons: [0.02, 0, 0],
      at: { local: [0, 0, Math.SQRT2] },
      ticks: 1,
    })
    w.step()
    // World lever z=1 mm, torque 20 kg mm²/s², inertia around Y=10.
    near(w.motion('a').spinRadS, [0, 2 / 120, 0])
  })
  test(backend + ' off-center impact changes spin only about the free axis', async () => {
    const { left, right } = source.physics.bodies
    const frame = evaluate({
      ...source,
      parts: {
        left: { ...source.parts.left, shape: 'box', dimensions: [2, 4, 4], position: [-2.1, 0, 0] },
        right: { ...source.parts.right, position: [0, 0.5, 0.8] },
      },
      physics: {
        ...source.physics,
        backend,
        bodies: { left: { ...left, shape: 'box', rotationAxis: 'z' }, right },
      },
    })
    const result = await simulate(frame, 3, 1, { profile: true, observe: ['left'] })
    const logged = await simulate(frame, 3, 1, { impactLog: {}, observe: ['left'] })
    assert.deepEqual(logged.frames, result.frames)
    if (backend === 'native') {
      const audit = result.profile!.diagnostics!.impacts!
      assert.ok(audit.bodyChecks > 0)
      assert.equal(audit.violations, 0)
    }
    const [x, y, z] = result.frames.at(-1)!.motion!.left.spinRadS
    assert.equal(x, 0)
    assert.equal(y, 0)
    assert.ok(Math.abs(z) > 1)
  })
}

test('formal contact receipts reject unmodeled world constraint reactions', async () => {
  await assert.rejects(
    openPhysics(rotor('native', 'x'), { onContact: () => {} }),
    /exclude rotationAxis reactions/,
  )
})
