import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import { verifyOfflineWin } from './offline-win.js'
import course from '../examples/skywell.json' with { type: 'json' }
import demo from '../examples/replays/skywell.json' with { type: 'json' }

const begin = { entity: 'pip', phase: 'begin', ground: 'deck' } as const
const landing = { ...begin, triangles: [10, 11] }
for (const backend of ['native', 'rapier']) {
  const physics = { ...course.physics, backend }
  const frame = evaluate({
    ...course,
    physics,
    game: {
      ...course.game,
      rules: [{ on: { type: 'support', ...landing }, actions: [{ type: 'score', amount: 1 }] }],
    },
  })
  test(backend + ' matches a landing rule and a sparse trace at the same substep', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      scene: frame.scene,
      base: (await studio.call('inspect', {})).revision,
      label: 'Landing',
    })
    const sim = await studio.call('simulate', {
      revision,
      steps: 20,
      stride: 20,
      stop: { kind: 'support', ...begin },
    })
    assert.equal(sim.breakpoint?.tick, 1)
    const trace = await studio.call('trace_game', {
      revision,
      ...demo,
      stride: 100,
      stop: { kind: 'support', ...landing },
    })
    const hit = trace.breakpoint
    assert.ok(hit?.kind === 'support' && hit.tick > 37 && hit.tick < 89)
    assert.deepEqual(
      trace.samples.map((s) => s.tick),
      [0, hit.tick],
    )
    const rule = trace.timeline.find((e) => e.kind === 'rule')
    assert.ok(rule?.kind === 'rule')
    assert.deepEqual(hit, { kind: 'support', tick: rule.tick, ...rule.support })
    assert.equal(trace.samples.at(-1)?.score, 1)
    const jump = await studio.call('trace_game', {
      revision,
      ...demo,
      stride: 100,
      stop: { kind: 'support', ...begin, phase: 'end' },
    })
    assert.equal(jump.breakpoint?.tick, 37)
    assert.equal((await replay(frame, demo.inputs)).ticks, hit.tick)
  })
  test(backend + ' preserves both edges of a region visited within one tick', async (t) => {
    const pip = physics.bodies.pip
    const fast = evaluate({
      ...course,
      physics: {
        ...physics,
        substeps: 8,
        bodies: { ...physics.bodies, pip: { ...pip, walk: { ...pip.walk, speed: 960 } } },
      },
    })
    const start = { ...begin, triangles: [0, 1] }
    const world = await openPhysics(fast, {
      supportWatches: [start, { ...start, phase: 'end' }, { ...begin, phase: 'end' }],
    })
    t.after(() => world.free())
    world.moveCharacter('pip', { x: 1, y: 0 })
    world.step()
    assert.equal(world.supportChange(0)?.substep, 1)
    const exit = world.supportChange(1)
    assert.ok(exit && exit.substep > 1 && start.triangles.includes(exit.triangle!))
    assert.equal(world.supportChange(2), undefined)
    world.step()
    assert.equal(world.supportChange(0), undefined)
    assert.equal(world.supportChange(1), undefined)
  })
  test(backend + ' offline landing trigger', { skip: !process.env.TEST_CHROME }, async (t) =>
    verifyOfflineWin(t, frame, demo),
  )
}
test('invalid character, sensor and missing or invalid mesh faces fail before stepping', async () => {
  const frame = evaluate(course)
  for (const watch of [
    { ...begin, entity: 'deck' },
    { ...begin, ground: 'star' },
    { ...landing, ground: undefined },
    { ...landing, triangles: [12] },
  ]) {
    await assert.rejects(
      openPhysics(frame, { supportWatches: [watch] }),
      /walking character|solid ground|Support triangle/,
    )
  }
})
