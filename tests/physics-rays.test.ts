import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio, type RayQuery } from '../src/sdk.js'
import { replay } from '../src/game/session.js'
import { navigate } from '../examples/prism-agent.js'
import level from '../examples/prism-lock.json' with { type: 'json' }
import route from '../examples/replays/prism-lock.json' with { type: 'json' }
import example from '../examples/physics.json' with { type: 'json' }

const forward: RayQuery = { from: 'pearl', direction: [1, 0, 0], maxDistance: 200 }
const down: RayQuery = { from: 'pearl', direction: [0, 0, -1], maxDistance: 10 }
function near(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b)
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' returns fitted box, sphere, cap and side hits with world normals', async (t) => {
    const parts: Record<string, unknown> = {},
      bodies: Record<string, unknown> = {}
    function add(name: string, shape: string, x: number, dimensions: number[], rotation = [0, 0, 0]) {
      parts[name] = { shape, dimensions, position: [x, 0, 0], rotation, material: 'brass' }
      bodies[name] = { shape, type: 'fixed' }
    }
    add('column', 'cylinder', 0, [6, 6, 10])
    add('drum', 'cylinder', 20, [6, 6, 10], [0, 90, 0])
    add('block', 'box', 40, [4, 8, 10], [0, 0, 45])
    add('ball', 'sphere', 60, [8, 8, 8])
    const w = await openPhysics(evaluate({ ...example, parts, physics: { backend, bodies } }))
    t.after(() => w.free())
    const [cap, wall, exit, rotated, box, ball, tangent, miss, far] = w.castRays([
      { origin: [0, 0, 10], direction: [0, 0, -2], maxDistance: 5 },
      { origin: [-10, 0, 0], direction: [3, 0, 0], maxDistance: 7 },
      { direction: [0, -2, 0], maxDistance: 3 },
      { origin: [10, 0, 0], direction: [1, 0, 0], maxDistance: 10 },
      { origin: [30, 0, 0], direction: [1, 0, 0], maxDistance: 10 },
      { origin: [60, 0, 0], direction: [1, 0, 0], maxDistance: 4 },
      { origin: [70, 4, 0], direction: [-1, 0, 0], maxDistance: 20 },
      { origin: [0, 0, 10], direction: [0, 0, -1], maxDistance: 4.99 },
      { origin: [1e9, 5, 0], direction: [-1, 0, 0], maxDistance: 1e9, exclude: ['block'] },
    ])
    assert.deepEqual(cap?.normal, [0, 0, 1])
    assert.deepEqual(cap?.point, [0, 0, 5])
    assert.deepEqual(wall?.normal, [-1, 0, 0])
    assert.deepEqual(exit?.point, [0, -3, 0])
    near(rotated!.distance, 5)
    near(rotated!.normal[0], -1)
    near(box!.distance, 10 - 2 * Math.SQRT2)
    near(box!.normal[1], -Math.SQRT1_2)
    assert.deepEqual(ball?.point, [64, 0, 0])
    assert.deepEqual(tangent?.normal, [0, 1, 0])
    assert.equal(miss, null)
    assert.equal(far, null)
  })
  test(
    backend + ' queries track the active filters, enabled state, reset and world lifetime',
    async (t) => {
      const w = await openPhysics(evaluate({ ...level, physics: { ...level.physics, backend } }))
      t.after(() => w.free())
      assert.equal(w.castRays([forward])[0]?.distance, 33)
      assert.equal(w.castRays([down])[0]?.distance, 4)
      assert.equal(w.castRays([{ ...forward, origin: [3, 0, 0] }])[0]?.distance, 30)
      w.setCollisions('pearl', ['foam', 'default'])
      assert.equal(w.castRays([forward])[0]?.body, 'foam_field')
      assert.equal(
        w.castRays([{ ...forward, from: undefined, origin: [-60, 0, 4] }])[0]?.body,
        'coral_field',
      )
      w.enable('foam_field', false)
      assert.equal(w.castRays([forward])[0]?.body, 'end0')
      assert.equal(w.castRays([{ ...forward, layers: ['foam'] }])[0], null)
      w.impulse('pearl', [40, 0, 0])
      w.step()
      assert.ok(w.castRays([forward])[0]!.distance < 148)
      w.reset('pearl')
      assert.equal(w.castRays([forward])[0]?.distance, 148)
      w.enable('pearl', false)
      assert.deepEqual(w.castRays([forward]), [null])
      assert.throws(() => w.castRays([{ ...forward, layers: ['unknown'] }]), /Unknown collision layer/)
      assert.throws(() => w.castRays([{ ...forward, direction: [0, 0, 0] }]), /nonzero/)
      assert.throws(() => w.castRays([{ ...forward, from: 'bad' }]), /Unknown physics body/)
      w.free()
      assert.throws(() => w.castRays([forward]), /freed/)
    },
  )
  test(backend + ' live agent adapts to changed speed and barrier placement', async () => {
    const scene = structuredClone(level)
    scene.physics.backend = backend
    const standard = await navigate(scene)
    scene.instances.coral.position[0] = -12
    scene.instances.foam.position[0] = 51
    scene.game.entities.pearl.controller.speed = 32
    const adapted = await navigate(scene)
    assert.notDeepEqual(standard, adapted)
    const frame = evaluate(scene)
    assert.equal((await replay(frame, standard.inputs)).won, false)
    assert.equal((await replay(frame, adapted.inputs)).won, true)
  })
}
test('solver samples and game trace include optional ray batches and respect the breakpoint filter', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    scene: evaluate(level).scene,
    base: 1,
    label: 'range',
  })
  const sim = await studio.call('simulate', { revision, steps: 3, stride: 2, rays: [forward, down] })
  assert.deepEqual(
    sim.frames.map((f) => f.hits?.map((h) => h?.distance)),
    [
      [33, 4],
      [33, 4],
      [33, 4],
    ],
  )
  const trace = await studio.call('trace_game', {
    revision,
    ...route,
    rays: [forward, down],
    stop: { kind: 'event', type: 'collisions' },
  })
  assert.equal(trace.samples.at(-2)?.hits?.[0]?.body, 'coral_field')
  assert.equal(trace.samples.at(-1)?.hits?.[0]?.body, 'foam_field')
  assert.equal(trace.samples.at(-1)?.hits?.[1]?.body, 'deck')
})
