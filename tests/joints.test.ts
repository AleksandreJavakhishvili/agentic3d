import './isolated.js'
import { verifyOfflineWin } from './offline-win.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { type MotorImpulse, evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { replay } from '../src/game/session.js'
import sample from '../examples/glancing.json' with { type: 'json' }
import game from '../examples/dial-catch.json' with { type: 'json' }
import demo from '../examples/replays/dial-catch.json' with { type: 'json' }

const parts = {
  base: { shape: 'box', dimensions: [2, 2, 2], position: [0, 0, 0], material: 'blue' },
  link: {
    shape: 'box',
    dimensions: [10, 2, 2],
    position: [5, 0, 0],
    material: 'amber',
    rotation: [20, 0, 0],
  },
}
const bodies = { base: { type: 'fixed', shape: 'box' }, link: { type: 'dynamic', shape: 'box' } }
const mount = { a: 'base', b: 'link' }
const drive = { damping: 200, maxEffort: 1e7, velocity: 2 }
const hinge = { type: 'hinge', axis: [0, 0, 2], limits: [-1, 1], motor: drive }
for (const backend of ['native', 'rapier'] as const) {
  function scene(joint: object, extra: object = {}) {
    return {
      ...sample,
      parts,
      physics: { backend, bodies, joints: { pivot: { ...mount, ...joint } }, ...extra },
    }
  }
  test(
    backend + ' fixed mount resists gravity and torque while ball joint permits swinging',
    async () => {
      for (const type of ['fixed', 'ball']) {
        const frame = evaluate(scene({ type }))
        const { frames } = await simulate(frame, 120, 1)
        const peak = Math.max(...frames.map((f) => f.joints!.pivot.gapMm))
        assert.ok(peak < (type === 'ball' ? 0.02 : 0.001), String(peak))
        const last = frames.at(-1)!
        assert.deepEqual(last.contacts, [])
        if (type === 'fixed') {
          assert.ok(Math.abs(last.transforms.link[12] - 5) < 0.001)
          assert.ok(last.joints!.pivot.rotationErrorRad! < 0.0001)
        } else assert.ok(frames.some((f) => f.transforms.link[14] < -4.9))
      }
    },
  )
  test(
    backend + ' hinge tracks velocity, respects angular stops and reverses after holding at the stop',
    async (t) => {
      const frame = evaluate(scene(hinge))
      const result = await simulate(frame, 120, 30)
      assert.deepEqual(await simulate(frame, 120, 30), result)
      const early = result.frames[1].joints!.pivot
      assert.ok(Math.abs(early.speedRadS! - 2) < 0.005)
      const last = result.frames.at(-1)!.joints!.pivot
      assert.ok(Math.abs(last.angleRad! - 1) < 0.001 && last.axisErrorRad! < 1e-4 && last.gapMm < 1e-4)
      const world = await openPhysics(frame)
      t.after(() => world.free())
      for (let i = 0; i < 480; i++) world.step()
      world.setMotorTarget('pivot', -2)
      for (let i = 0; i < 180; i++) world.step()
      assert.ok(Math.abs(world.jointState().pivot.angleRad! + 1) < 0.001)
      assert.throws(() => world.setMotorTarget('missing', 0), /motorized/)
      assert.throws(() => world.setMotorTarget('pivot', NaN))
      if (backend === 'rapier')
        await assert.rejects(openPhysics(frame, { energy: true }), /joint motors/)
    },
  )
  test(backend + ' motor effort bounds travel and slider rejects invalid targets', async (t) => {
    for (const maxEffort of [1, 1e7]) {
      const w = await openPhysics(
        evaluate(
          scene(
            {
              type: 'slider',
              axis: [0, 0, 1],
              limits: [-10, 10],
              motor: { position: 8, damping: 20, stiffness: 100, maxEffort },
            },
            { gravity: [0, 0, 0] },
          ),
        ),
      )
      t.after(() => w.free())
      assert.throws(() => w.setMotorTarget('pivot', 11), /outside/)
      for (let i = 0; i < 180; i++) w.step()
      const state = w.jointState().pivot
      assert.ok(state.gapMm < 1e-4 && state.rotationErrorRad! < 1e-4)
      if (maxEffort === 1) {
        // One kg with a 1 kg mm/s² cap accelerates by at most 1 mm/s².
        assert.ok(state.travelMm! > 0 && state.travelMm! < 1.2)
        assert.ok(state.speedMmS! > 0 && state.speedMmS! <= 1.501)
      } else {
        assert.ok(Math.abs(state.travelMm! - 8) < 0.3)
        for (let i = 0; i < 300; i++) w.step()
        assert.ok(Math.abs(w.jointState().pivot.travelMm! - 8) < 0.01)
        w.setMotorTarget('pivot', -6)
        for (let i = 0; i < 480; i++) w.step()
        assert.ok(Math.abs(w.jointState().pivot.travelMm! + 6) < 0.01)
      }
    }
  })
  test(backend + ' joint schema checks travel, axes, bodies and invalid endpoints', async () => {
    for (const bad of [
      { axis: [0, 0, 0] },
      { limits: [0, 5] },
      { limits: [1, 2] },
      { motor: { stiffness: 1, damping: 1, maxEffort: 1, position: 3 } },
      { a: 'link' },
      { b: 'missing' },
    ]) {
      assert.throws(() => evaluate(scene({ ...hinge, ...bad })))
    }
    assert.throws(
      () => evaluate(scene(hinge, { bodies: { ...bodies, link: bodies.base } })),
      /dynamic body/,
    )
  })
  test(backend + ' prefab placements rotate joint axes and keep independent motors', async (t) => {
    const frame = evaluate({
      ...sample,
      parts: {},
      prefabs: {
        unit: {
          parts,
          bodies,
          joints: { guide: { ...mount, type: 'slider', axis: [1, 0, 0], motor: drive } },
        },
      },
      instances: {
        left: { prefab: 'unit', position: [0, 0, 0] },
        right: { prefab: 'unit', position: [30, 0, 0], rotation: [0, 0, 90] },
      },
      physics: { backend, bodies: {}, gravity: [0, 0, 0] },
    })
    const w = await openPhysics(frame)
    t.after(() => w.free())
    w.setMotorTarget('right_guide', -2)
    for (let i = 0; i < 120; i++) w.step()
    const { left_guide, right_guide } = w.jointState()
    assert.ok(
      left_guide.travelMm! > 1.9 && right_guide.travelMm! < -1.9,
      JSON.stringify({ left_guide, right_guide }),
    )
    assert.ok(w.transforms().right_link[13] < 3.1 && w.transforms().left_link[12] > 6.9)
    w.enable('right_link', false)
    assert.equal(w.jointState().right_guide.active, false)
    w.enable('right_link', true)
    assert.equal(w.jointState().right_guide.active, true)
  })
  test(
    backend + ' Dial Catch reacts to a timed motor command through headless and studio replay',
    async (t) => {
      const frame = evaluate({ ...game, physics: { ...game.physics, backend } })
      const win = await replay(frame, demo.inputs)
      assert.equal(win.status, 'won')
      assert.equal(win.ticks, backend === 'native' ? 170 : 172)
      assert.equal(win.events.filter((e) => e.type === 'motor').length, 1)
      assert.ok(win.joints!.slide.gapMm < 0.01)
      for (const ticks of [1, 190])
        assert.equal(
          (
            await replay(frame, [
              { x: 0, y: 0, ticks },
              { x: 0, y: 0, action: true, ticks: 280 },
            ])
          ).status,
          'lost',
        )
      const studio = openStudio()
      t.after(() => studio.close())
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        label: 'Dial Catch',
        scene: frame.scene,
      })
      assert.equal(
        ((await studio.call('play', { revision, ...demo })) as { ticks: number }).ticks,
        win.ticks,
      )
      if (backend === 'native') {
        const replayEnergy = await studio.call('trace_game', {
          revision,
          ...demo,
          energy: true,
          stride: 170,
        })
        const last = replayEnergy.samples.at(-1)!
        assert.equal(last.tick, win.ticks)
        assert.ok(Math.abs(last.energy!.residualJ) < 2e-8)
        assert.ok(last.energy!.peakGain.valueJ < 5e-8)
        const { motors, motorWorkJ } = last.energy!
        assert.ok(motors!.slide.deliveredJ > 0 && motors!.sweep.deliveredJ > 0)
        assert.ok(
          Math.abs(
            motorWorkJ - Object.values(motors!).reduce((sum, m) => sum + m.deliveredJ - m.absorbedJ, 0),
          ) < 1e-14,
        )
      }
      const trace = await studio.call('trace_game', {
        revision,
        ...demo,
        stop: { kind: 'event', type: 'motor', entity: 'slide' },
      })
      assert.equal(trace.samples.at(-1)?.tick, 162)
      const atCommand = trace.samples.at(-1)!.joints!.slide.travelMm!
      const control = await simulate(frame, 162, 162)
      assert.equal(atCommand, control.frames[1].joints!.slide.travelMm)
      assert.ok(win.joints!.slide.travelMm! > atCommand + 4)
      await assert.rejects(
        studio.call('trace_game', {
          revision,
          ...demo,
          stop: { kind: 'event', type: 'motor', entity: 'invalid' },
        }),
        /Unknown joint/,
      )
      const result = await studio.call('simulate', { revision, steps: 60, stride: 60 })
      assert.ok(result.frames[1].joints!.sweep.angleRad! > 0.45)
    },
  )
  test(
    backend + ' offline game drives joints from recorded input',
    { skip: !process.env.TEST_CHROME },
    async (t) => {
      await verifyOfflineWin(t, evaluate({ ...game, physics: { ...game.physics, backend } }), demo)
    },
  )

  test(
    backend + ' two free bodies transfer a push across an offset joint and preserve total momentum',
    async (t) => {
      const frame = evaluate(
        scene(
          { type: 'ball', anchorA: [1, 0, 0] },
          {
            gravity: [0, 0, 0],
            bodies: {
              base: { type: 'dynamic', shape: 'box', mass: 2 },
              link: { ...bodies.link, mass: 1 },
            },
          },
        ),
      )
      const world = await openPhysics(frame)
      t.after(() => world.free())
      world.impulse('link', [0, 15, 0])
      for (let i = 0; i < 120; i++) world.step()
      const va = world.motion('base').velocityMmS
      const vb = world.motion('link').velocityMmS
      assert.ok(Math.abs(va[1]) > 0.1)
      for (let i = 0; i < 3; i++) assert.ok(Math.abs(2 * va[i] + vb[i] - (i === 1 ? 15 : 0)) < 0.001)
      assert.ok(world.jointState().pivot.gapMm < 0.001)
    },
  )
  if (backend !== 'native') continue
  test('native slider meets an external stop and moves again when the stop is removed', async (t) => {
    const input = scene(
      { type: 'slider', axis: [1, 0, 0], motor: drive },
      { backend: 'native', gravity: [0, 0, 0], bodies: { ...bodies, stop: bodies.base } },
    )
    const frame = evaluate({
      ...input,
      parts: { ...parts, stop: { ...parts.base, position: [12, 0, 0] } },
    })
    const world = await openPhysics(frame, { energy: true })
    t.after(() => world.free())
    for (let i = 0; i < 180; i++) world.step()
    const state = world.jointState().pivot
    assert.ok(Math.abs(state.travelMm! - 1) < 1e-5, JSON.stringify(state))
    assert.ok(Math.abs(state.speedMmS!) < 1e-5, JSON.stringify(state))
    assert.ok(state.gapMm < 1e-6)
    const work = world.energy()!.motorWorkJ
    for (let i = 0; i < 30; i++) world.step()
    assert.ok(Math.abs(world.energy()!.motorWorkJ - work) < 1e-14)
    world.enable('stop', false)
    for (let i = 0; i < 120; i++) world.step()
    assert.ok(world.jointState().pivot.travelMm! > 2.9)
  })
  test('native hinge effort includes the parallel axis term at an offset mount', async (t) => {
    const frame = evaluate(
      scene({ ...hinge, motor: { ...drive, maxEffort: 10 } }, { backend: 'native', gravity: [0, 0, 0] }),
    )
    const world = await openPhysics(frame, { energy: true })
    t.after(() => world.free())
    world.step()
    const inertia = (10 ** 2 + 2 ** 2) / 12 + 5 ** 2
    assert.ok(Math.abs(world.energy()!.motorWorkJ - ((10 / 120) ** 2 / (2 * inertia)) * 1e-6) < 1e-20)
    assert.ok(Math.abs(world.jointState().pivot.speedRadS! - 10 / 120 / inertia) < 1e-10)
  })
  test('native motor work tracks acceleration, braking and inactive substeps without changing playback', async (t) => {
    for (const substeps of [1, 4]) {
      const frame = evaluate(
        scene(
          { type: 'slider', axis: [1, 0, 0], motor: { ...drive, velocity: 100, maxEffort: 12 } },
          { gravity: [0, 0, 0], substeps },
        ),
      )
      const samples: MotorImpulse[] = []
      const w = await openPhysics(frame, { onMotor: (r) => samples.push(r) })
      t.after(() => w.free())
      const before = w.energy()!
      for (let i = 0; i < 30; i++) w.step()
      const powered = w.energy()!
      // One kg accelerates for a quarter second to 3 mm/s.
      assert.ok(Math.abs(powered.motorWorkJ - 4.5e-6) < 1e-16)
      assert.equal(powered.motors!.pivot.absorbedJ, 0)
      assert.equal(before.motors!.pivot.deliveredJ, 0)
      assert.equal(samples.length, 30 * substeps)
      assert.ok(
        samples.every((s) => s.type === 'slider' && Math.abs(s.impulse - 12 * s.seconds) < 1e-12),
      )
      w.setMotorTarget('pivot', -100)
      for (let i = 0; i < 30; i++) w.step()
      const stopped = w.energy()!
      assert.ok(Math.abs(stopped.motors!.pivot.absorbedJ - 4.5e-6) < 1e-16)
      assert.ok(Math.abs(stopped.motorWorkJ) < 1e-16)
      assert.ok(Math.abs(stopped.residualJ) < 1e-16)
      assert.ok(stopped.peakRise.valueJ < 1e-16)
      w.enable('link', false)
      w.step()
      assert.equal(samples.length, 60 * substeps)
      assert.equal(w.energy()!.motorWorkJ, stopped.motorWorkJ)
      const sim = await simulate(frame, 30, 15, { energy: true })
      assert.deepEqual(
        sim.frames.map(({ energy, ...other }) => other),
        (await simulate(frame, 30, 15)).frames,
      )
      assert.deepEqual(sim.frames.at(-1)!.energy, powered)
    }
  })
}
