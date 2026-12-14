import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate } from '../src/scene.js'
import { openPhysics } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import { traceGame } from '../src/game/trace.js'
import level from '../examples/prism-lock.json' with { type: 'json' }
import route from '../examples/replays/prism-lock.json' with { type: 'json' }

function fixture(backend: string, allowed?: string[], count = 0) {
  const parts: Record<string, unknown> = {
    deck: level.parts.deck,
    pearl: { ...level.parts.pearl, position: [0, 0, 4] },
  }
  const bodies: Record<string, unknown> = {
    deck: { ...level.physics.bodies.deck, layer: 'base', collidesWith: allowed },
    pearl: { ...level.physics.bodies.pearl, layer: 'zinc', collidesWith: ['base'] },
  }
  for (let i = 0; i < count; i++) {
    parts['block' + i] = { ...level.parts.pearl, position: [i * 10, 50, 0] }
    bodies['block' + i] = { type: 'fixed', shape: 'sphere', layer: 'group' + (i % 14) }
  }
  return {
    ...level,
    parts,
    instances: undefined,
    prefabs: undefined,
    game: undefined,
    physics: { ...level.physics, backend, bodies },
  }
}
test('validate layer references after expansion, including actions that never fire', () => {
  assert.throws(() => evaluate(fixture('native', ['missing'])), /Unknown collision layer missing/)
  assert.throws(() => evaluate(fixture('native', ['zinc', 'zinc'])), /Duplicate collision layer/)
  const many = fixture('native', [], 15)
  many.physics.bodies.block14 = { type: 'fixed', shape: 'sphere', layer: 'extra' }
  assert.throws(() => evaluate(many), /at most 16/)
  const scene = (target: string, collidesWith: string[]) => ({
    ...level,
    game: {
      ...level.game,
      rules: [{ on: { type: 'action' }, actions: [{ type: 'collisions', target, collidesWith }] }],
    },
  })
  assert.throws(() => evaluate(scene('star', [])), /Missing body star/)
  assert.throws(() => evaluate(scene('pearl', ['absent'])), /Unknown collision layer absent/)
})
for (const backend of ['native', 'rapier']) {
  test(backend + ' respects mutual filtering, highest bit and empty lists', async (t) => {
    for (const [allowed, solid] of [
      [['zinc'], true],
      [['base'], false],
      [[], false],
    ] as const) {
      const world = await openPhysics(evaluate(fixture(backend, [...allowed], 48)))
      t.after(() => world.free())
      for (let i = 0; i < 36; i++) world.step()
      const z = world.transforms().pearl[14]
      assert.ok(solid ? Math.abs(z - 4) < 0.1 : z < -10, String(z))
      assert.deepEqual(world.contacts(), solid ? [['deck', 'pearl']] : [])
      if (!solid && backend === 'native') assert.equal(world.diagnostics()!.narrowPhaseTests, 0)
    }
  })
  test(
    backend + ' changing support filters clears stale contacts and wakes the resting body',
    async (t) => {
      const world = await openPhysics(evaluate(fixture(backend, ['zinc'])))
      t.after(() => world.free())
      for (let i = 0; i < 480; i++) world.step()
      assert.equal(world.contacts().length, 1)
      assert.throws(() => world.setCollisions('deck', ['typo']), /Unknown collision layer/)
      assert.equal(world.contacts().length, 1)
      world.setCollisions('deck', [])
      assert.deepEqual(world.contacts(), [])
      for (let i = 0; i < 40; i++) world.step()
      assert.ok(world.transforms().pearl[14] < -10)
      world.reset('pearl')
      world.setCollisions('deck')
      world.step()
      assert.equal(world.contacts().length, 1)
      world.setCollisions('pearl', [])
      world.reset('pearl')
      world.enable('pearl', false)
      world.enable('pearl', true)
      world.step()
      assert.deepEqual(world.contacts(), [])
      world.setCollisions('pearl')
      world.step()
      assert.equal(world.contacts().length, 1)
    },
  )
  test(
    backend + ' Prism Lock requires two separate actions and preserves visible barriers',
    async () => {
      const frame = evaluate({ ...level, physics: { ...level.physics, backend } })
      const stuck = await replay(frame, [{ x: 1, y: 0, ticks: 468 }])
      assert.equal(stuck.score, 1)
      assert.ok(stuck.transforms.pearl[12] < -38)
      const held = await replay(frame, [route.inputs[0], { x: 1, y: 0, ticks: 348, action: true }])
      assert.equal(held.score, 2)
      assert.deepEqual(held.collisionOverrides, { pearl: ['default', 'foam'] })
      const won = await replay(frame, route.inputs)
      assert.ok(won.won)
      assert.equal(won.collisionOverrides, undefined)
      assert.deepEqual(
        won.events.filter((e) => e.type === 'collisions').map((e) => e.tick),
        [121, 347, won.ticks],
      )
      const trace = await traceGame(frame, {
        ...route,
        stride: 100,
        offset: 0,
        limit: 256,
        watch: ['pearl', 'coral_field'],
        stop: { kind: 'event', type: 'collisions', entity: 'pearl' },
      })
      const last = trace.samples.at(-1)!
      assert.equal(last.tick, 121)
      assert.equal(last.objects.coral_field.visible, true)
      assert.deepEqual(last.objects.pearl.collidesWith, ['default', 'foam'])
    },
  )
}

test('sweep skips same-layer moving pairs before solving even with coincident centers', async (t) => {
  const source = fixture('native', ['zinc'], 48)
  for (let i = 0; i < 16; i++) {
    source.parts['twin' + i] = source.parts.pearl
    source.physics.bodies['twin' + i] = source.physics.bodies.pearl
  }
  const world = await openPhysics(evaluate(source))
  t.after(() => world.free())
  world.step()
  assert.ok(world.diagnostics()!.sweepPasses > 0)
  assert.equal(world.contacts().length, 17)
  assert.ok(world.contacts().every(([a]) => a === 'deck'))
})
