import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import { packageGame } from '../src/game.js'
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
function scene(joint: object, extra: object = {}) {
  return {
    ...sample,
    parts,
    physics: { backend: 'rapier', bodies, joints: { pivot: { ...mount, ...joint } }, ...extra },
  }
}
test('fixed mount resists gravity and torque while ball joint permits swinging', async () => {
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
})
test('hinge tracks velocity, respects angular stops and reverses after holding at the stop', async (t) => {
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
  await assert.rejects(openPhysics(frame, { energy: true }), /joint motors/)
})
test('motor effort bounds travel and slider rejects invalid targets', async (t) => {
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
test('joint schema checks travel, axes, bodies and native overrides', async () => {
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
  assert.throws(() => evaluate(scene(hinge, { backend: 'native' })), /require the Rapier/)
  assert.throws(
    () => evaluate(scene(hinge, { bodies: { ...bodies, link: bodies.base } })),
    /dynamic body/,
  )
})
test('prefab placements rotate joint axes and keep independent motors', async (t) => {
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
    physics: { backend: 'rapier', bodies: {}, gravity: [0, 0, 0] },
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
test('Dial Catch reacts to a timed motor command through headless and studio replay', async (t) => {
  const frame = evaluate(game)
  const win = await replay(frame, demo.inputs)
  assert.equal(win.status, 'won')
  assert.equal(win.ticks, 172)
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
})
test('offline game drives joints from recorded input', { skip: !process.env.TEST_CHROME }, async (t) => {
  const { html } = await packageGame(evaluate(game), 1, demo)
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(pathToFileURL(html).href)
  await page.getByRole('button', { name: 'Watch replay' }).click({ timeout: 10000 })
  await page.waitForFunction(() => document.body.dataset.status === 'won', null, { timeout: 20000 })
  assert.deepEqual(errors, [])
})

test('two free bodies transfer a push across an offset joint and preserve total momentum', async (t) => {
  const frame = evaluate(
    scene(
      { type: 'ball', anchorA: [1, 0, 0] },
      {
        gravity: [0, 0, 0],
        bodies: { base: { type: 'dynamic', shape: 'box', mass: 2 }, link: { ...bodies.link, mass: 1 } },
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
})
