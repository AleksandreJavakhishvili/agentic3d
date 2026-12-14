import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openPhysics } from '../src/sdk.js'
import { contactCertificate, contactSource, checkContactPacket } from '../src/physics/certificate.js'
import { simulate } from '../src/physics.js'
import twin from '../examples/twin-impact.json' with { type: 'json' }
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
    const frame = strike(backend, 'z')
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

function strike(backend: string, rotationAxis: string) {
  const { left, right } = source.physics.bodies
  return evaluate({
    ...source,
    parts: {
      left: { ...source.parts.left, shape: 'box', dimensions: [2, 4, 4], position: [-2.1, 0, 0] },
      right: { ...source.parts.right, position: [0, 0.5, 0.8] },
    },
    physics: {
      ...source.physics,
      backend,
      bodies: { left: { ...left, shape: 'box', rotationAxis }, right },
    },
  })
}

async function capture(frame: ReturnType<typeof evaluate>, balances: true | 'inertia', tick = 1) {
  const packet = contactCertificate({ tick, balances, geometry: true }, tick)
  const world = await openPhysics(frame, packet.probes)
  try {
    for (let i = 0; i < tick; i++) world.step()
    return packet.serialize(1, frame.scene)
  } finally {
    world.free()
  }
}

for (const axis of ['x', 'y', 'z', 'locked']) {
  test('contact balance reconstructs the ' + axis + ' reaction and checks its work', async () => {
    const data = await capture(strike('native', axis), 'inertia')
    const packet = JSON.parse(data)
    assert.equal(packet.version, 21)
    const end = packet.samples[0].ends[0]
    assert.equal(end.rotationAxis, axis)
    if (axis === 'locked') near(end.reactionKgMm2S, [0, 57.6, -36])
    else assert.equal(end.reactionKgMm2S['xyz'.indexOf(axis)], 0)
    const proof = await contactSource(data)
    assert.equal(proof.reactionChecks, 1)
    assert.equal(proof.inertiaChecks, 1)
    if (process.env.TEST_LEAN) assert.equal((await checkContactPacket(proof)).status, 'verified')
    delete end.reactionKgMm2S
    await assert.rejects(contactSource(JSON.stringify(packet)), /rotation reaction/)
  })
}

test(
  'Lean rejects a missing support moment and a balanced forgery on a free axis',
  { skip: !process.env.TEST_LEAN },
  async () => {
    const data = await capture(strike('native', 'x'), true)
    for (const forged of [false, true]) {
      const packet = JSON.parse(data)
      const end = packet.samples[0].ends[0]
      if (forged) {
        // Spin stays zero and linear and angular balances still close.
        end.after.angular[0] += 1
        end.reactionKgMm2S[0] += 1
      } else end.reactionKgMm2S[1] = 0
      const result = await checkContactPacket(await contactSource(JSON.stringify(packet)))
      assert.ok(result.status === 'rejected', JSON.stringify(result))
      assert.equal(result.failedCheck, 'reaction')
      assert.equal(result.failedEndpoint, 0)
    }
  },
)

test('one consistent reaction covers all manifold points', async () => {
  const frame = strike('native', 'locked')
  const scene = structuredClone(frame.scene)
  const wall = scene.physics!.bodies.right
  wall.shape = 'box'
  const data = await capture(evaluate(scene), 'inertia')
  const packet = JSON.parse(data)
  assert.ok(packet.samples.length > 1)
  const proof = await contactSource(data)
  assert.equal(proof.reactionChecks, 1)
  if (process.env.TEST_LEAN) assert.equal((await checkContactPacket(proof)).status, 'verified')
  packet.samples[1].ends[0].reactionKgMm2S[0] += 1
  await assert.rejects(contactSource(JSON.stringify(packet)), /Inconsistent contact body state/)
})

test('compound reaction combines opposite signed impulses at different children', async () => {
  const scene = structuredClone(twin)
  Object.assign(scene.physics.bodies.bridge, { rotationAxis: 'x' })
  const frame = evaluate(scene)
  const data = await capture(frame, 'inertia', 12)
  assert.equal(data, await capture(frame, 'inertia', 12))
  const packet = JSON.parse(data)
  const proof = await contactSource(data)
  assert.equal(proof.reactionChecks, 1)
  assert.equal(proof.bodyChecks, 3)
  assert.equal(proof.armChecks, 2)
  // Offsets ±3 times impulses 27 and 5.4 give a net 64.8 about Z.
  for (const [i, side] of [1, 0].entries()) {
    const end = packet.samples[i].ends[side]
    assert.equal(end.owner, 'bridge')
    near(end.reactionKgMm2S, [0, 0, -64.8])
  }
  if (process.env.TEST_LEAN) assert.equal((await checkContactPacket(proof)).status, 'verified')
  packet.samples[1].ends[0].rotationAxis = 'locked'
  await assert.rejects(contactSource(JSON.stringify(packet)), /Inconsistent rotation axis/)
})

test('CCD ignores a torque entirely resisted by a fixed world axis', async (t) => {
  const w = await openPhysics(rotor('native', 'z'))
  t.after(() => w.free())
  for (const sign of [-1, 1])
    w.force({
      target: 'a',
      space: 'world',
      newtons: [0, 0, sign * 100],
      at: { local: [0, sign, 0] },
      ticks: 1,
    })
  w.step()
  assert.equal(w.diagnostics()!.substeps, 1)
  near(w.motion('a').spinRadS, [0, 0, 0])
  near(w.motion('a').velocityMmS, [0, 0, 0])
})
