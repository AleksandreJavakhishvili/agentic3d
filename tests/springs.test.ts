import { refinePhysics } from '../src/physics/refinement.js'
import { pickPlace } from '../examples/pick-place.js'
import { createSession } from '../src/game/session.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Matrix4, Vector3 } from 'three'
import { openPhysics, simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'
import { freezeMotion } from '../src/motion.js'
import example from '../examples/oscillator.json' with { type: 'json' }
import wave from '../examples/pendulum-wave.json' with { type: 'json' }

function fixture(backend: string, link = {}, physics = {}) {
  return evaluate({
    ...example,
    physics: {
      ...example.physics,
      backend,
      dt: 0.001,
      springs: { s: { ...example.physics.springs.s, integrator: undefined, ...link } },
      ...physics,
    },
  })
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' matches a harmonic oscillator and settles under load', async () => {
    const f = fixture(backend)
    const result = await simulate(f, 628, 157)
    for (const { step, transforms } of result.frames) {
      const actual = transforms.bob[14]
      assert.ok(Math.abs(actual - (10 - 2 * Math.cos(0.01 * step))) < 0.08, String(actual))
      assert.ok(Math.abs(transforms.wire[10] - (actual - 30)) < 1e-5)
    }
    const hanging = fixture(backend, { damping: 20 }, { gravity: [0, 0, -300] })
    const settled = (await simulate(hanging, 2000, 2000)).frames[1]
    assert.ok(Math.abs(settled.transforms.bob[14] - 7) < 0.01)
    assert.ok(Math.abs(settled.springLoads!.s - 300) < 0.5)
  })
  test(backend + ' obeys slack, compression, disabled bodies and reset', async (t) => {
    const slack = fixture(backend, { restLength: 25, tensionOnly: true })
    const { frames } = await simulate(slack, 5, 5)
    assert.equal(frames[1].transforms.bob[14], 8)
    assert.equal(frames[1].springLoads!.s, 0)
    const world = await openPhysics(fixture(backend, { restLength: 25 }))
    t.after(() => world.free())
    world.enable('top', false)
    world.step()
    assert.deepEqual(world.springLoads(), {})
    assert.equal(world.transforms().bob[14], 8)
    world.enable('top', true)
    world.step()
    assert.ok(world.springLoads().s < 0)
    const after = world.transforms()
    assert.ok(after.bob[14] < 8)
    world.reset('bob')
    world.step()
    assert.deepEqual(world.transforms(), after)
  })
  test(backend + ' keeps the mass center fixed and applies torque at offset anchors', async () => {
    const f = fixture(
      backend,
      { anchorB: [0.8, 0, 0] },
      {
        bodies: {
          top: { type: 'dynamic', shape: 'sphere', mass: 2 },
          bob: { type: 'dynamic', shape: 'sphere' },
        },
      },
    )
    const { frames } = await simulate(f, 100, 10)
    for (const { transforms: t } of frames) assert.ok(Math.abs(2 * t.top[14] + t.bob[14] - 68) < 0.003)
    assert.ok(Math.abs(frames.at(-1)!.transforms.bob[2]) > 0.1)
  })
  test(backend + ' driver speed contributes to damping on the first tick', async () => {
    const { scene } = fixture(backend, { restLength: 22, damping: 5 })
    const f = evaluate({
      ...scene,
      animation: {
        duration: 1,
        tracks: [
          {
            target: 'parts.top.position',
            keys: [
              { time: 0, value: [0, 0, 30] },
              { time: 1, value: [0, 0, 40] },
            ],
          },
        ],
      },
      physics: {
        ...scene.physics,
        bodies: { ...scene.physics!.bodies, top: { type: 'kinematic', shape: 'sphere' } },
      },
    })
    const { frames } = await simulate(f, 1, 1)
    assert.ok(Math.abs(frames[1].springLoads!.s - 51 / 1.0051) < 0.001)
    assert.ok(frames[1].transforms.bob[14] > 8)
  })
  test(backend + ' disabling an endpoint hides its connector in a game', async (t) => {
    const { scene } = fixture(backend)
    const f = evaluate({
      ...scene,
      game: {
        mode: 'sandbox',
        player: 'bob',
        goal: 2,
        instructions: 'Release',
        entities: {},
        rules: [{ on: { type: 'action' }, actions: [{ type: 'enable', target: 'top', value: false }] }],
      },
    })
    const session = await createSession(f)
    t.after(() => session.free())
    session.step({ x: 0, y: 0, action: true })
    assert.deepEqual(session.snapshot().hidden, ['top', 'wire'])
  })
  test(backend + ' wave connectors meet both anchors after freezing a pose', async () => {
    const f = evaluate({ ...wave, physics: { ...wave.physics, backend } })
    const frozen = evaluate(await freezeMotion(f.scene, 0.5))
    for (const s of Object.values(wave.physics.springs)) {
      const m = new Matrix4().fromArray(frozen.model.objects[s.visual].matrix)
      const top = new Vector3(0, 0, -0.5).applyMatrix4(m)
      const end = new Vector3(0, 0, 0.5).applyMatrix4(m)
      const ball = new Vector3().fromArray(frozen.model.objects[s.b].matrix, 12)
      assert.ok(top.distanceTo(new Vector3(s.anchorA[2], 0, 89)) < 1e-6)
      assert.ok(end.distanceTo(ball) < 1e-6)
    }
  })
}
test('springs reject invalid names, conflicting visuals and nonphysical values', () => {
  for (const bad of [
    { a: 'ghost' },
    { a: 'bob' },
    { stiffness: 0 },
    { damping: -1 },
    { anchorB: [0, 0] },
    { visual: 'bob' },
    { restLength: -2 },
  ]) {
    assert.throws(() => fixture('native', bad))
  }
  assert.throws(
    () =>
      fixture(
        'native',
        {},
        { bodies: { top: { type: 'fixed', shape: 'sphere' }, bob: { type: 'fixed', shape: 'sphere' } } },
      ),
    /dynamic/,
  )
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' balanced external load leaves a resting spring unloaded', async (t) => {
    const frame = fixture(
      backend,
      { restLength: 22, damping: 20 },
      {
        gravity: [0, 0, -1000],
        forces: [{ target: 'bob', start: 1, end: 50, newtons: [0, 0, 1] }],
      },
    )
    const world = await openPhysics(frame)
    t.after(() => world.free())
    for (let i = 0; i < 50; i++) world.step()
    assert.ok(Math.abs(world.motion('bob').centerMm[2] - 8) < 1e-5)
    assert.ok(Math.abs(world.springLoads().s) < 1e-4)
    world.step()
    assert.ok(Math.abs(world.springLoads().s) > 0)
  })
}

test('point mounts require bilateral, zero-length links', () => {
  for (const link of [{ restLength: 1 }, { restLength: 0, tensionOnly: true }])
    assert.throws(() => fixture('native', { mode: 'point', ...link }), /Point springs/)
})

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' point mount damps transverse motion at coincident anchors', async () => {
    const frame = fixture(
      backend,
      { mode: 'point', restLength: 0, damping: 10, anchorA: [0, 0, -22] },
      {
        bodies: {
          top: { type: 'fixed', shape: 'sphere' },
          bob: { type: 'dynamic', shape: 'sphere', mass: 1, velocity: [30, 40, 0] },
        },
      },
    )
    const sample = (await simulate(frame, 1, 1, { observe: ['bob'] })).frames[1]
    const speed = 50 / (1 + 0.001 * (10 + 0.001 * 100))
    assert.ok(Math.abs(Math.hypot(...sample.motion!.bob.velocityMmS) - speed) < 0.001)
    assert.ok(Math.abs(sample.springLoads!.s - (50 - speed) * 1000) < 0.01)
  })
  test(
    backend + ' carries an unlinked load by friction, releases it and fails without friction',
    async () => {
      for (const friction of [0.8, 0]) {
        const { frames } = await simulate(evaluate(pickPlace(backend, friction)), 336, 24, {
          observe: ['block'],
        })
        const at = (i: number) => frames[i].motion!.block.centerMm
        const near = (i: number, ...target: number[]) =>
          assert.ok(
            at(i).every((v, j) => Math.abs(v - target[j]) < 1),
            String(at(i)),
          )
        if (!friction) {
          frames.forEach((_, i) => near(i, 0, 0, 14))
          continue
        }
        near(6, 0, 0, 54)
        near(9, 0, 40, 54)
        near(10, 0, 40, 54)
        near(14, 0, 40, 14)
      }
    },
  )
}

for (const backend of ['native', 'rapier'] as const) {
  test(
    backend + ' stiff opposing springs preserve equilibrium and equal springs share the load',
    async (t) => {
      const dt = 0.01,
        stiffness = 1e6,
        damping = 10
      const link = { a: 'top', b: 'bob', stiffness, damping, restLength: 21 }
      for (const reverse of [false, true]) {
        const compressed = { ...link, restLength: 23 }
        const springs = reverse ? { a: compressed, b: link } : { a: link, b: compressed }
        const world = await openPhysics(fixture(backend, {}, { dt, springs }), { energy: true })
        t.after(() => world.free())
        for (let tick = 1; tick <= 100; tick++) world.step()
        assert.ok(Math.abs(world.motion('bob').velocityMmS[2]) < 1e-7)
        assert.ok(Math.abs(world.motion('bob').centerMm[2] - 8) < 1e-9)
        assert.ok(Math.abs(world.energy()!.residualJ) < 1e-12)
        assert.ok(Math.abs(world.springLoads().a - (reverse ? -1 : 1) * stiffness) < 1e-5)
      }
      const gain = dt * (damping + dt * stiffness)
      const world = await openPhysics(fixture(backend, {}, { dt, springs: { a: link, b: link } }), {
        energy: true,
      })
      t.after(() => world.free())
      world.step()
      const expected = stiffness / (1 + 2 * gain)
      for (const load of Object.values(world.springLoads())) assert.ok(Math.abs(load - expected) < 1e-7)
      const observed = world.springSolve()!
      assert.ok(Math.abs(observed.a.axes[0].closingMmS - 2 * expected * dt) < 1e-9)
      observed.a.axes[0].impulseKgMmS = 0
      assert.ok(Math.abs(world.springSolve()!.a.axes[0].impulseKgMmS - expected * dt) < 1e-9)
    },
  )

  test(
    backend + ' a coupled spring solve releases an unloaded cable without compressing it',
    async (t) => {
      const link = { a: 'top', b: 'bob', stiffness: 1e6, restLength: 21 }
      const cable = { ...link, tensionOnly: true, restLength: 21.75 }
      const w = await openPhysics(
        fixture(backend, {}, { dt: 0.01, springs: { a: cable, b: link, c: link } }),
        { energy: true },
      )
      t.after(() => w.free())
      w.step()
      const { a, b, c } = w.springLoads()
      assert.equal(a, 0)
      assert.ok(Math.abs(b - 1e6 / 201) < 1e-7)
      assert.ok(Math.abs(b - c) < 1e-7)
    },
  )
}

for (const backend of ['native', 'rapier'] as const)
  test(backend + ' dense parallel springs balance under a bounded matrix-free solve', async () => {
    for (const cable of [false, true]) {
      const springs = Object.fromEntries(
        Array.from({ length: 128 }, (_, i) => [
          's' + i,
          {
            a: 'top',
            b: 'bob',
            stiffness: 1e6,
            damping: 10,
            restLength: i % 2 ? 21 : cable ? 21.75 : 23,
            tensionOnly: cable,
          },
        ]),
      )
      const f = fixture(backend, {}, { dt: 0.01, substeps: 2, springs })
      const sim = await simulate(f, 1, 1, { profile: true, energy: true })
      const report = sim.profile!.springs!
      assert.ok(report.matrixFreeGroups > 0)
      assert.equal(report.unresolvedGroups, 0)
      assert.ok(report.worst!.errorKgMmS < 1e-7, JSON.stringify(report))
      assert.equal(report.worst!.tick, 1)
      assert.ok([1, 2].includes(report.worst!.substep))
      const sample = sim.frames[1]
      if (cable) assert.equal(sample.springLoads!.s0, 0)
      else {
        assert.equal(report.axes, 256)
        assert.ok(Math.abs(sample.transforms.bob[14] - 8) < 1e-9)
        assert.ok(Math.abs(sample.energy!.residualJ) < 1e-11)
      }
      assert.deepEqual(sample.springLoads, (await simulate(f, 1, 1)).frames[1].springLoads)
    }
  })

for (const backend of ['native', 'rapier'] as const)
  test(
    backend + ' spring transfers isolate the applied impulse from gravity and held loads',
    async (t) => {
      const scene = fixture(
        backend,
        { anchorB: [0.8, 0, 0] },
        {
          gravity: [0, 0, -1000],
          forces: [{ target: 'bob', start: 1, end: 1, newtons: [1, 0, 0] }],
        },
      )
      const world = await openPhysics(scene, { auditSprings: true })
      t.after(() => world.free())
      assert.equal(world.springTransfers(), undefined)
      world.step()
      const transfers = world.springTransfers()!
      assert.equal(transfers.length, 1)
      const { name, before, after } = transfers[0]
      assert.equal(name, 'bob')
      assert.deepEqual(before.velocityMmS, [0, 0, 0])
      const [x, , z] = after.velocityMmS
      assert.ok(z > 0)
      assert.ok(Math.abs(after.spinRadS[1] + (0.8 * z) / 0.4) < 1e-5)
      const final = world.motion('bob').velocityMmS
      assert.ok(Math.abs(final[0] - x - 1) < 1e-5)
      assert.ok(Math.abs(final[2] - z + 1) < 1e-5)
      after.velocityMmS[0] = 12345
      assert.equal(world.springTransfers()![0].after.velocityMmS[0], x)
    },
  )

for (const backend of ['native', 'rapier'])
  test(backend + ' oscillator refinement tracks exact motion over ten cycles', async () => {
    const steps = 754,
      dt = 1 / 120
    for (const integrator of ['implicit', example.physics.springs.s.integrator]) {
      const run = (substeps: number) => fixture(backend, { integrator }, { dt, substeps })
      const { comparisons } = await refinePhysics(run(2), steps)
      const series = await Promise.all(
        [1, 2, 4, 8].map(async (n) =>
          (await simulate(run(n), steps, 1)).frames.map((f) => f.transforms.bob[14]),
        ),
      )
      const errors = series.map((samples) =>
        Math.max(...samples.map((z, t) => Math.abs(z - (10 - 2 * Math.cos(10 * dt * t))))),
      )
      for (const [i, row] of comparisons.entries()) {
        const deltas = series[i].map((z, t) => Math.abs(z - series[i + 1][t]))
        assert.ok(Math.abs(row.peaks.centerMm!.delta - Math.max(...deltas)) < 1e-5)
        assert.ok(errors[i + 1] < errors[i])
        assert.equal(row.contactMismatchTicks, 0)
      }
      assert.ok(errors[3] < (integrator === 'symplectic' ? 0.015 : 0.6))
      if (integrator === 'symplectic') assert.ok(errors[0] < 0.13)
    }
  })
