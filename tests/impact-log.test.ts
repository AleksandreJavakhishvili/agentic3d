import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openStudio, openPhysics, sceneSchema, type ImpactEvent } from '../src/sdk.js'
import { simulate } from '../src/physics.js'
import template from '../examples/glancing.json' with { type: 'json' }
import transfer from '../examples/oblique-transfer.json' with { type: 'json' }

function channel(shape = 'sphere') {
  const { left, right } = template.parts
  const wall = { ...template.physics.bodies.right, shape }
  return evaluate({
    ...template,
    parts: {
      ball: { ...left, shape, position: [0, 0, 0] },
      east: { ...right, shape, position: [2.04, 0, 0] },
      west: { ...right, shape, position: [-2.04, 0, 0] },
    },
    physics: {
      ...template.physics,
      contactTiming: 'entry',
      substeps: 2,
      bodies: {
        ball: { ...template.physics.bodies.left, shape },
        east: wall,
        west: wall,
      },
    },
  })
}

function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' differs from ' + expected)
}

test('the impulse log preserves repeated hits, unsampled ticks and the substep clock', async () => {
  const frame = channel()
  const plain = await simulate(frame, 2, 2)
  const result = await simulate(frame, 2, 2, { impactLog: {} })
  assert.deepEqual(result.frames, plain.frames)
  assert.ok(!plain.impactLog)
  const log = result.impactLog!
  assert.equal(log.events[0].impulseComponents, 'full')
  assert.equal(log.total, 8)
  assert.equal(log.nextOffset, null)
  for (const [i, event] of log.events.entries()) {
    const distance = 0.04 + 0.08 * i
    const time = distance / 36
    const tick = Math.ceil((4 + 8 * i) / 30)
    assert.equal(event.tick, tick)
    close(event.seconds, time)
    close(event.fraction, time / result.dt - tick + 1)
    assert.equal(event.substep, Math.ceil(2 * event.fraction))
    assert.deepEqual(event.pair, ['ball', i % 2 ? 'west' : 'east'])
    close(event.closingMmS, 36)
    close(event.normalImpulseKgMmS, 72)
    close(event.impulseKgMmS[0], i % 2 ? 72 : -72)
    close(event.pointMm[0], i % 2 ? -1.04 : 1.04)
  }
})

test('multipoint responses sum once and SDK events own their arrays', async (t) => {
  const scene = channel('box')
  const events: ImpactEvent[] = []
  const w = await openPhysics(scene, { onImpact: (event) => events.push(event) })
  t.after(() => w.free())
  w.step()
  assert.equal(events.length, 4)
  const hit = events[0]
  assert.equal(hit.points, 4)
  close(hit.normalImpulseKgMmS, 72)
  close(hit.pointMm[1], 0)
  close(hit.pointMm[2], 0)
  hit.pair[0] = 'mutated'
  hit.normal[0] = 500
  assert.equal(events[2].pair[0], 'ball')
  close(events[2].normal[0], -1)
  close(w.motion('ball').velocityMmS[0], 36)
})

test('agent requests page filtered events in solver order and stop at the completed tick', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Transfer',
    scene: sceneSchema.parse(transfer),
  })
  const args = {
    revision,
    steps: 4,
    stride: 4,
    stop: {
      kind: 'contact' as const,
      phase: 'begin' as const,
      pair: ['left', 'right'] as [string, string],
    },
  }
  const first = await studio.call('simulate', { ...args, impactLog: { limit: 1 }, capture: 'impact' })
  assert.equal(first.frames.at(-1)!.step, 1)
  assert.equal(first.impactLog!.total, 2)
  assert.equal(first.impactLog!.nextOffset, 1)
  close(first.impactLog!.events[0].seconds, 0.002)
  const second = await studio.call('simulate', { ...args, impactLog: { offset: 1, limit: 1 } })
  assert.equal(second.impactLog!.nextOffset, null)
  close(second.impactLog!.events[0].seconds, 0.005)
  const filtered = await studio.call('simulate', { ...args, impactLog: { pair: ['target', 'right'] } })
  assert.deepEqual(filtered.impactLog!.events, second.impactLog!.events)
  for (const impactLog of [{ minClosingMmS: 22 }, { minNormalImpulseKgMmS: 22 }]) {
    const empty = await studio.call('simulate', { ...args, impactLog })
    assert.deepEqual(empty.impactLog, { total: 0, nextOffset: null, events: [] })
  }
  await assert.rejects(studio.call('simulate', { ...args, impactLog: { limit: 1001 } }))
  await assert.rejects(
    studio.call('simulate', { ...args, impactLog: { pair: ['left', 'missing'] } }),
    /Unknown impact log body/,
  )
  await assert.rejects(
    simulate(evaluate({ ...template, physics: { ...template.physics, backend: 'rapier' } }), 1, 1, {
      impactLog: { minClosingMmS: 2, maxClosingMmS: 1 },
    }),
    /minimum exceeds maximum/,
  )
})

test('sandbox replay exposes the same impulses independently of rule pagination', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const game = {
    mode: 'sandbox',
    player: 'left',
    instructions: 'Observe',
    goal: 1,
    entities: {},
    rules: [
      {
        on: { type: 'contact', entity: 'right', other: 'target' },
        actions: [{ type: 'score', amount: 1 }],
      },
    ],
  }
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Replay',
    scene: sceneSchema.parse({ ...transfer, game }),
  })
  const args = { revision, inputs: [{ ticks: 1, x: 0, y: 0 }], limit: 1 }
  const plain = await studio.call('trace_game', args)
  const { impactLog, ...gameTrace } = await studio.call('trace_game', { ...args, impactLog: {} })
  const standalone = await studio.call('simulate', { revision, steps: 1, impactLog: {} })
  assert.deepEqual(gameTrace, plain)
  assert.equal(impactLog!.total, 2)
  assert.equal(gameTrace.timeline.length, 1)
  assert.deepEqual(impactLog, standalone.impactLog)
})

test('impulses through resting faces are recorded before the next drift', async (t) => {
  const box = { ...template.physics.bodies.left, shape: 'box', velocity: [0, 0, 0], restitution: 0 }
  const scene = evaluate({
    ...template,
    parts: {
      left: { ...template.parts.left, shape: 'box', position: [-2, 0, 0] },
      right: { ...template.parts.right, shape: 'box', position: [0, 0, 0] },
    },
    physics: { ...template.physics, bodies: { left: box, right: box } },
  })
  const events: ImpactEvent[] = []
  const w = await openPhysics(scene, { onImpact: (event) => events.push(event) })
  t.after(() => w.free())
  w.step()
  w.impulse('left', [10, 0, 0])
  w.step()
  close(w.motion('right').velocityMmS[0], 5)
  const hit = events.find((e) => e.normalImpulseKgMmS > 1)
  assert.ok(hit)
  assert.equal(hit.tick, 2)
  assert.equal(hit.subdivision, 0)
  close(hit.seconds, template.physics.dt)
  close(hit.fraction, 0)
  close(hit.normalImpulseKgMmS, 5)
})

test('Rapier reports the normal load on the moving body in either order without changing motion', async () => {
  const { left, right } = template.physics.bodies
  for (const shape of ['sphere', 'box'])
    for (const sign of [1, -1]) {
      const moving = sign === 1 ? 'left' : 'right'
      const fixed = sign === 1 ? 'right' : 'left'
      const frame = evaluate({
        ...template,
        parts: {
          left: { ...template.parts.left, shape, position: [-2, 0, 0] },
          right: { ...template.parts.right, shape },
        },
        physics: {
          ...template.physics,
          backend: 'rapier',
          substeps: 2,
          bodies: {
            [moving]: { ...left, shape, velocity: [36 * sign, 0, 0] },
            [fixed]: { ...right, shape },
          },
        },
      })
      const plain = await simulate(frame, 3, 1, { observe: [moving] })
      const logged = await simulate(frame, 3, 1, {
        observe: [moving],
        impactLog: { pair: [fixed, moving] },
      })
      assert.deepEqual(logged.frames, plain.frames)
      const [event] = logged.impactLog!.events
      assert.deepEqual(event.pair, [moving, fixed])
      assert.deepEqual([event.tick, event.substep, event.fraction], [1, 1, 0.5])
      close(event.seconds, template.physics.dt / 2)
      close(event.pointMm[0], -1)
      close(event.closingMmS, 36)
      assert.equal(event.impulseComponents, 'normal')
      const vx = plain.frames[1].motion![moving].velocityMmS[0]
      assert.ok(Math.abs(vx - 36 * sign - event.impulseKgMmS[0]) < 1e-4)
      if (shape === 'sphere') close(event.normalImpulseKgMmS, 72)
    }
})

test('Rapier distinguishes frictional velocity change from reported normal impulse', async () => {
  const { left, right } = template.physics.bodies
  const surface = { friction: 0.6, restitution: 0.5 }
  const frame = evaluate({
    ...template,
    parts: { ...template.parts, left: { ...template.parts.left, position: [-2, 0, 0] } },
    physics: {
      ...template.physics,
      backend: 'rapier',
      bodies: { left: { ...left, ...surface, velocity: [36, 10, 0] }, right: { ...right, ...surface } },
    },
  })
  const result = await simulate(frame, 1, 1, { observe: ['left'], impactLog: {} })
  const [hit] = result.impactLog!.events
  close(hit.impulseKgMmS[0], -54)
  close(hit.impulseKgMmS[1], 0)
  assert.equal(hit.impulseComponents, 'normal')
  assert.ok(result.frames[1].motion!.left.velocityMmS[1] < 10)
})

test('Rapier dynamic pair impulse agrees with momentum change on both bodies', async () => {
  const moving = template.physics.bodies.left
  const frame = evaluate({
    ...template,
    parts: { ...template.parts, left: { ...template.parts.left, position: [-2, 0, 0] } },
    physics: {
      ...template.physics,
      backend: 'rapier',
      bodies: { left: moving, right: { ...moving, mass: 3, velocity: [-4, 0, 0] } },
    },
  })
  const options = { observe: ['left', 'right'], impactLog: {} }
  const result = await simulate(frame, 3, 1, options)
  assert.deepEqual(result.impactLog, (await simulate(frame, 3, 1, options)).impactLog)
  assert.equal(result.impactLog!.total, 1)
  const [hit] = result.impactLog!.events
  const motion = result.frames[1].motion!
  // Reduced mass 3/4 kg, relative speed 40 mm/s, restitution 1.
  close(hit.closingMmS, 40)
  assert.ok(Math.abs(hit.normalImpulseKgMmS - 60) < 1e-4)
  assert.ok(Math.abs(motion.left.velocityMmS[0] - 36 + hit.normalImpulseKgMmS) < 1e-4)
  assert.ok(Math.abs(3 * (motion.right.velocityMmS[0] + 4) - hit.normalImpulseKgMmS) < 1e-4)
})
