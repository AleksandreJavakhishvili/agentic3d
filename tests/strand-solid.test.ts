import './isolated.js'
import { single, straight } from '../verification/strand-fixture.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { brushGame } from '../examples/brush-game.js'
import demo from '../examples/replays/brush-game.json' with { type: 'json' }
import { replay } from '../src/game/session.js'
import { verifyOfflineWin } from './offline-win.js'
import { pressScene } from '../examples/press.js'

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' fiber contact wins on the first touch only with movement', async (t) => {
    const scene = brushGame(backend)
    const frame = evaluate(scene)
    const idle = await replay(frame, [{ x: 0, y: 0, ticks: 150 }])
    assert.equal(idle.score, 0)
    const win = await replay(frame, demo.inputs)
    assert.equal(win.won, true)
    assert.equal(win.ticks, 44)
    assert.equal(win.score, 1)
    const brush = win.strands!.brush
    assert.equal(brush.carrierLoad!.body, 'pad')
    const hit = brush.solidContact!
    assert.ok(hit.impulseKgMmS!.shoe[0] < 0)
    assert.ok(hit.friction!.sticking > 0)
    assert.equal(hit.friction!.limitHits, 0)
    const rule = scene.game.rules[0]
    const anyBody = {
      ...scene,
      game: { ...scene.game, rules: [{ ...rule, on: { type: 'strandSolid', entity: 'brush' } }] },
    }
    assert.equal((await replay(evaluate(anyBody), demo.inputs)).ticks, 44)
    rule.on.body = 'pad'
    await assert.rejects(async () => replay(evaluate(scene), demo.inputs), /solidContacts/)
    if (process.env.TEST_CHROME) await verifyOfflineWin(t, frame, demo)
  })
  test(backend + ' press bends strands without visual compression and releases them', async (t) => {
    const scene = pressScene(true, backend)
    scene.fibers.brush.count = 120
    const w = await openPhysics(evaluate(scene))
    t.after(() => w.free())
    let first = 0
    for (let i = 1; i <= 240; i++) {
      w.step()
      const state = w.strandState().brush
      const contact = state.solidContact!
      if (contact.peak && !first) first = i
      assert.ok((contact.residual?.depthMm ?? 0) < 1e-6, JSON.stringify(contact))
      if (i === 120) {
        assert.equal(w.strandSolid('brush', 'shoe'), 'shoe')
        assert.equal(w.strandSolid('brush'), 'shoe')
        assert.deepEqual(contact.bodies, ['shoe'])
        assert.ok(state.maxTipDisplacementMm > 5)
        const nodes = w.strandNodes('brush')
        // Independent check at all centerline samples in the footprint.
        for (const { joint, tip } of nodes)
          for (let k = 0; k <= 10; k++) {
            const [x, y, z] = joint.positionMm.map((p, ax) => p + ((tip.positionMm[ax] - p) * k) / 10)
            if (Math.abs(x) < 9.5 - 1e-5 && Math.abs(y) < 15 - 1e-5)
              assert.ok(z <= 6.00001 || z >= 9.99999)
          }
      }
    }
    assert.equal(first, 40)
    assert.equal(w.strandSolid('brush'), undefined)
    assert.ok(w.strandState().brush.maxTipDisplacementMm < 0.5)
    assert.deepEqual(w.strandState().brush.solidContact!.bodies, [])
  })

  test(
    backend + ' a moving body receives an equal and opposite tip impulse only when mass is enabled',
    async (t) => {
      for (const coupled of [false, true]) {
        const frame = single(backend, 'box', [0, 0, 11.2], coupled)
        const world = await openPhysics(frame)
        t.after(() => world.free())
        world.step()
        const report = world.strandState().brush.solidContact!
        assert.equal(report.peak?.t, 1, JSON.stringify(report))
        const body = world.motion('shoe').velocityMmS[2]
        const tip = world.strandNodes('brush')[0].tip
        const v = (tip.positionMm[2] - tip.previousMm[2]) / world.dt
        assert.ok(Math.abs(body - (coupled ? -30 : -60)) < 1e-4, String(body))
        assert.ok(Math.abs((report.impulseKgMmS?.shoe[2] ?? 0) - (body + 60)) < 1e-4)
        assert.ok(Math.abs(body - v) < 1e-4, String(v))
        world.reset('shoe')
        assert.equal(world.strandState().brush.solidContact!.peak, undefined)
        world.enable('shoe', false)
        world.step()
        assert.equal(world.strandState().brush.solidContact!.corrections, 0)
      }
    },
  )
}

for (const shape of ['sphere', 'box', 'cylinder'])
  test(shape + ' contacts inside a tapered link when both endpoints miss', async (t) => {
    const w = await openPhysics(single('native', shape, [1.02, 0, 7.5]))
    t.after(() => w.free())
    const result = w.strandState().brush.solidContact!.residual!
    assert.equal(result.link, 1)
    assert.ok(result.t > 0.2 && result.t < 0.8, JSON.stringify(result))
    assert.ok(result.depthMm > 0)
    w.step()
    const { peak, residual } = w.strandState().brush.solidContact!
    assert.equal(peak?.link, 1)
    assert.ok((residual?.depthMm ?? 0) < 1e-6)
  })

test('unknown, duplicated and visually compressed solid targets are rejected at authoring', () => {
  const scene = pressScene(true)
  for (const names of [['unknown'], ['shoe', 'shoe']])
    assert.throws(() =>
      evaluate({
        ...scene,
        fibers: {
          brush: {
            ...scene.fibers.brush,
            dynamics: { frequencyHz: 10, damping: 10, solidContacts: names },
          },
        },
      }),
    )
  assert.throws(
    () => evaluate({ ...scene, fibers: { brush: { ...scene.fibers.brush, compressAgainst: 'shoe' } } }),
    /visual compression/,
  )
})
test('strandSolid breakpoints agree in simulation and sandbox replay across sparse samples', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const press = pressScene(true)
  press.fibers.brush.count = 120
  const scene = evaluate({
    ...press,
    parts: {
      ...press.parts,
      ball: { material: 'rim', shape: 'sphere', dimensions: [2, 2, 2], position: [80, 0, 100] },
    },
    physics: {
      ...press.physics,
      bodies: { ...press.physics!.bodies, ball: { type: 'dynamic', shape: 'sphere' } },
    },
    game: { mode: 'sandbox', player: 'ball', instructions: 'Press', goal: 1, entities: {}, rules: [] },
  }).scene
  const { revision } = await studio.call('replace', { base: 1, scene, label: 'Press' })
  const stop = { kind: 'strandSolid' as const, entity: 'brush', body: 'shoe' }
  const sim = await studio.call('simulate', { revision, steps: 60, stride: 60, stop })
  const game = await studio.call('trace_game', {
    revision,
    inputs: [{ x: 0, y: 0, ticks: 60 }],
    stride: 60,
    watch: ['brush'],
    stop,
  })
  assert.deepEqual(sim.breakpoint, { ...stop, tick: 40 })
  assert.deepEqual(game.breakpoint, sim.breakpoint)
  assert.deepEqual(game.samples.at(-1)!.objects.brush.strands, sim.frames.at(-1)!.strands!.brush)
  await assert.rejects(
    studio.call('simulate', { revision, steps: 60, stop: { ...stop, body: 'ball' } }),
    /solidContacts/,
  )
})

test('solid contact covers the wide lower ring and reports a trapped pin', async (t) => {
  const w = await openPhysics(single('native', 'sphere', [1.19, 0, 2.5]))
  const trapped = await openPhysics(single('native', 'sphere', [0, 0, 0.5]))
  t.after(() => {
    w.free()
    trapped.free()
  })
  const hit = w.strandState().brush.solidContact!.residual!
  assert.equal(hit.link, 0)
  assert.ok(hit.depthMm > 0.04 && hit.depthMm < 0.05, JSON.stringify(hit))
  w.step()
  assert.ok((w.strandState().brush.solidContact!.residual?.depthMm ?? 0) < 1e-6)
  trapped.step()
  const current = trapped.strandState().brush.solidContact!
  assert.ok(current.residual!.depthMm > 1)
  current.bodies.length = 0
  current.peak!.depthMm = 0
  const replay = trapped.strandState().brush.solidContact!
  assert.ok(replay.peak!.depthMm > 1)
  assert.deepEqual(replay.bodies, ['shoe'])
})

for (const backend of ['native', 'rapier'] as const)
  for (const shape of ['box', 'sphere', 'cylinder'])
    test(
      backend + ' swept ' + shape + ' crossing leaves both endpoints clear but moves the strand',
      async (t) => {
        for (const ccd of [false, true]) {
          const world = await openPhysics(single(backend, shape, [-4, 0, 7.5], true, [720, 0, 0], ccd))
          t.after(() => world.free())
          assert.equal(world.strandState().brush.solidContact!.residual, undefined)
          world.step()
          const report = world.strandState().brush.solidContact!
          assert.equal(report.residual, undefined, JSON.stringify(report))
          if (!ccd) {
            assert.equal(report.corrections, 0)
            assert.equal(world.strandPositions('brush')[0], 0)
            continue
          }
          // At first touch, the sphere center is one radius from the
          // tapered side. For an extruded shape its bottom rim touches.
          const r = 0.29 * 0.6
          const factor = 1 / Math.sqrt(1 - (r / 5) ** 2)
          const clearance = shape === 'sphere' ? (1 + r / 2) * factor : 1 + 0.7 * r * factor
          const hit = report.firstSweep!
          assert.equal(hit.link, 1)
          assert.ok(hit.lowerFraction < hit.fraction)
          assert.ok(hit.fraction - hit.lowerFraction <= 2 ** -24)
          assert.ok(Math.abs(hit.fraction - (4 - clearance) / 6) < 2e-7, JSON.stringify(report))
          assert.equal(report.sweepLimitHits, 0)
          assert.equal(report.sweptCorrections, 1)
          assert.ok(report.corrections > 0, JSON.stringify(report))
          assert.ok(world.strandPositions('brush')[0] > 1)
          assert.ok(world.motion('shoe').velocityMmS[0] < 720)
        }
      },
    )

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' rotating blade contacts the link only inside the tick', async (t) => {
    const scene = single(backend, 'box', [-3, 0, 7.5], false, [0, 0, 0], true).scene
    scene.parts!.shoe.dimensions = [8, 0.4, 2]
    const w = await openPhysics(
      straight(
        evaluate({
          ...scene,
          physics: { ...scene.physics, bodies: { shoe: { type: 'kinematic', shape: 'box' } } },
          animation: {
            duration: 1,
            tracks: [
              {
                target: 'parts.shoe.rotation',
                keys: [
                  { time: 0, value: [0, 0, -60] },
                  { time: 1 / 120, value: [0, 0, 60] },
                ],
              },
            ],
          },
        }),
      ),
    )
    t.after(() => w.free())
    assert.equal(w.strandState().brush.solidContact!.residual, undefined)
    w.step()
    const report = w.strandState().brush.solidContact!
    const r = 0.29 * 0.6
    const expected =
      0.5 - Math.asin((0.2 + (0.7 * r) / Math.sqrt(1 - (r / 5) ** 2)) / 3) / ((2 * Math.PI) / 3)
    assert.ok(Math.abs(report.firstSweep!.fraction - expected) < 3e-7, JSON.stringify(report))
    assert.ok(w.strandPositions('brush')[1] > 0)
  })
  test(
    backend +
      ' substeps preserve first entry time, reset and disabled motion do not leave phantom contacts',
    async (t) => {
      const f = single(backend, 'sphere', [-5, 0, 7.5], false, [840, 0, 0], true)
      f.scene.physics!.substeps = 2
      const w = await openPhysics(f)
      t.after(() => w.free())
      w.step()
      const s = w.strandState().brush.solidContact!
      const r = 0.29 * 0.6
      assert.equal(s.firstSweep?.substep, 2)
      assert.ok(s.firstSweep.lowerFraction >= 0.5)
      assert.ok(s.firstSweep.fraction - s.firstSweep.lowerFraction <= 2 ** -25)
      assert.ok(
        Math.abs(s.firstSweep!.fraction - (5 - (1 + r / 2) / Math.sqrt(1 - (r / 5) ** 2)) / 7) < 3e-7,
      )
      s.firstSweep!.fraction = 0
      assert.ok(w.strandState().brush.solidContact!.firstSweep!.fraction > 0.5)
      w.reset('shoe')
      assert.equal(w.strandState().brush.solidContact!.firstSweep, undefined)
      w.enable('shoe', false)
      w.step()
      assert.equal(w.strandState().brush.solidContact!.corrections, 0)
    },
  )
}

for (const backend of ['native', 'rapier'] as const) {
  test(backend + ' high speed near miss leaves the strand untouched', async (t) => {
    const w = await openPhysics(single(backend, 'sphere', [-4, 1.2, 7.5], false, [1680, 0, 0], true))
    t.after(() => w.free())
    w.step()
    const contact = w.strandState().brush.solidContact!
    assert.equal(contact.sweepLimitHits, 0)
    assert.equal(contact.corrections, 0)
    assert.equal(contact.firstSweep, undefined)
  })
  test(backend + ' a moving carrier sweeps its fiber through a stationary sphere', async (t) => {
    const scene = single(backend, 'sphere', [0, 0, 7.5], false, [0, 0, 0], true).scene
    scene.parts!.pad.position = [-4, 0, 0]
    const w = await openPhysics(
      straight(
        evaluate({
          ...scene,
          physics: {
            ...scene.physics,
            bodies: {
              shoe: { type: 'fixed', shape: 'sphere' },
              pad: { type: 'dynamic', shape: 'box', mass: 1, velocity: [720, 0, 0] },
            },
          },
        }),
      ),
    )
    t.after(() => w.free())
    w.step()
    const contact = w.strandState().brush.solidContact!
    assert.ok(contact.firstSweep, JSON.stringify(contact))
    assert.equal(contact.sweepLimitHits, 0)
    assert.equal(contact.residual, undefined)
  })
}
