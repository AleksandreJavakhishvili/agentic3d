import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openPhysics, openStudio, type RayQuery } from '../src/sdk.js'
import { crossingScene } from '../examples/fiber-crossing.js'
import { readFile } from 'node:fs/promises'
import { verifyOfflineWin } from './offline-win.js'
import { replay } from '../src/game/session.js'
import arcade from '../examples/sun-arcade.json' with { type: 'json' }
import recording from '../examples/replays/sun-arcade.json' with { type: 'json' }
import source from '../examples/glancing.json' with { type: 'json' }

function gate(backend = 'native', x = 0) {
  const part = (shape: string, position: number[], dimensions: number[]) => ({
    shape,
    position,
    dimensions,
    material: 'blue',
  })
  return {
    ...source,
    parts: {
      arch: part('box', [0, 0, 7], [10, 2, 2]),
      east: { ...part('cylinder', [4, 0, -4], [2, 2, 6]), parent: 'arch' },
      west: { ...part('box', [-4, 0, -4], [2, 2, 6]), parent: 'arch' },
      ball: part('sphere', [x, -6, 2], [2, 2, 2]),
    },
    physics: {
      backend,
      gravity: [0, 0, 0],
      dt: 1 / 120,
      bodies: {
        arch: { type: 'fixed', shape: 'box', compound: { east: 'cylinder', west: 'box' } },
        ball: { ...source.physics.bodies.left, velocity: [0, 60, 0] },
      },
    },
  }
}
const ray: RayQuery = { origin: [4, -6, 2], direction: [0, 1, 0], maxDistance: 20 }
for (const backend of ['native', 'rapier']) {
  test(backend + ' compound opening, child surfaces, exclusions and live filters', async (t) => {
    const frame = evaluate(gate(backend))
    const w = await openPhysics(frame)
    t.after(() => w.free())
    assert.equal(w.colliderParts('arch').length, 3)
    assert.throws(() => w.enable('east', false), /Unknown physics body/)
    assert.equal(w.castRays([{ ...ray, from: 'ball', origin: [0, 0, 0] }])[0], null)
    const [hit] = w.castRays([ray])
    assert.equal(hit?.body, 'arch')
    assert.equal(hit?.part, 'east')
    assert.equal(hit?.distance, 5)
    assert.equal(w.castRays([{ ...ray, exclude: ['arch'] }])[0], null)
    const [sweep] = w.castShapes([{ ...ray, shape: { type: 'sphere', radius: 1 } }])
    assert.equal(sweep?.part, 'east')
    assert.ok(Math.abs(sweep!.distance - 4) < 1e-5)
    w.enable('arch', false)
    assert.equal(w.castRays([ray])[0], null)
    w.enable('arch', true)
    const fromBall = { ...ray, from: 'ball', origin: [4, 0, 0] as [number, number, number] }
    w.setCollisions('arch', [])
    assert.equal(w.castRays([fromBall])[0], null)
    w.setCollisions('arch')
    assert.equal(w.castRays([fromBall])[0]?.part, 'east')
    for (let i = 0; i < 24; i++) {
      w.step()
      assert.deepEqual(w.contacts(), [])
    }
    assert.ok(w.motion('ball').centerMm[1] > 5)
    assert.deepEqual(Object.keys(w.transforms()).sort(), ['arch', 'ball'])
    assert.deepEqual(Object.keys(frame.scene.physics!.bodies).sort(), ['arch', 'ball'])
  })
  test(backend + ' hits report the root and a reverse sweep identifies the source member', async (t) => {
    const w = await openPhysics(evaluate(gate(backend, -4)))
    t.after(() => w.free())
    const [reverse] = w.castShapes([{ from: 'arch', direction: [0, -1, 0], maxDistance: 20 }])
    assert.equal(reverse?.sourcePart, 'west')
    assert.equal(reverse?.body, 'ball')
    let impact
    for (let i = 0; i < 14; i++) {
      impact = w.step(backend === 'native' ? ['arch', 'ball'] : undefined)
      if (w.contacts().length) break
    }
    assert.deepEqual(w.contacts(), [['arch', 'ball']])
    if (backend === 'native') assert.ok(Math.abs(impact!.seconds - 4 / 60) < 1e-7)
    w.enable('arch', false)
    assert.deepEqual(w.contacts(), [])
  })
  test(backend + ' compound sensor coalesces simultaneous entries and exits', async (t) => {
    const scene = gate(backend, -4)
    scene.parts.east.position = [-4, 0, -4]
    Object.assign(scene.physics.bodies.arch, { sensor: true })
    const w = await openPhysics(evaluate(scene))
    t.after(() => w.free())
    const events = []
    for (let i = 0; i < 24; i++) {
      w.step()
      events.push(...w.sensorState()!.events)
    }
    assert.deepEqual(
      events.map((e) => [e.phase, e.sensor, e.other]),
      [
        ['begin', 'arch', 'ball'],
        ['end', 'arch', 'ball'],
      ],
    )
  })
  test(backend + ' translating compound carries its colliders through the player', async (t) => {
    const scene = gate(backend, 4)
    scene.physics.bodies.arch.type = 'kinematic'
    scene.physics.bodies.ball.velocity = [0, 0, 0]
    const w = await openPhysics(
      evaluate({
        ...scene,
        animation: {
          duration: 1,
          tracks: [
            {
              target: 'parts.arch.position',
              keys: [
                { time: 0, value: [0, 0, 7] },
                { time: 1, value: [0, -12, 7] },
              ],
            },
          ],
        },
      }),
    )
    t.after(() => w.free())
    let contact = false
    for (let i = 0; i < 60; i++) {
      w.step()
      contact ||= w.contacts().some(([a, b]) => a === 'arch' && b === 'ball')
    }
    assert.ok(contact)
    assert.ok(w.motion('ball').centerMm[1] < -7)
  })
}
test('reject independent bodies, unrelated parts and animated member poses', () => {
  const duplicate = gate()
  Object.assign(duplicate.physics.bodies, { east: { type: 'fixed', shape: 'box' } })
  assert.throws(() => evaluate(duplicate), /unused rigid child/)
  const unrelated = gate()
  unrelated.parts.east.parent = 'ball'
  assert.throws(() => evaluate(unrelated), /rigid descendant/)
  assert.throws(
    () =>
      evaluate({
        ...gate(),
        animation: {
          duration: 1,
          tracks: [
            {
              target: 'parts.east.position',
              keys: [
                { time: 0, value: [0, 0, 0] },
                { time: 1, value: [1, 0, 0] },
              ],
            },
          ],
        },
      }),
    /rigid descendant/,
  )
})

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' Sun Arcade uses both posts of each prefab in navigation and game rules',
    async (t) => {
      const frame = evaluate({ ...arcade, physics: { ...arcade.physics, backend } })
      const straight = await replay(frame, [{ x: 1, y: 0, ticks: 600 }])
      assert.equal(straight.status, 'lost')
      assert.ok(straight.events.some((e) => e.type === 'contact' && e.entity === 'gate1_bridge'))
      const studio = openStudio()
      t.after(() => studio.close())
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        scene: frame.scene,
        label: 'Sun Arcade',
      })
      const route = await studio.call('navigate_game', {
        revision,
        floor: 'deck',
        target: [50, 0],
        timing: {},
      })
      assert.deepEqual(route.replay, recording)
      assert.ok(route.timing?.verified)
      const win = await replay(frame, recording.inputs)
      assert.equal(win.status, 'won')
      assert.equal(win.ticks, 560)
    },
  )
}
test('Sun Arcade clears both compound arches offline', { skip: !process.env.TEST_CHROME }, async (t) => {
  await verifyOfflineWin(t, evaluate(arcade), recording)
})

test('fiber certificates select the physical member without conflating it with its root', async (t) => {
  const scene = crossingScene('native', 'sphere', [-14, 5, 9], false, [960, 0, 0], true)
  const part = scene.parts!.shoe
  scene.parts!.tip = { ...part, parent: 'shoe', position: [0, 0, -10] }
  scene.physics!.bodies.shoe = {
    type: 'kinematic',
    shape: 'sphere',
    compound: { tip: 'sphere' },
    friction: 0.5,
    restitution: 0,
  }
  const frame = evaluate({
    ...scene,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.shoe.position',
          keys: [
            { time: 0, value: [-14, 5, 19] },
            { time: 1, value: [946, 5, 19] },
          ],
        },
      ],
    },
  })
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: frame.scene,
    label: 'Compound tip',
  })
  for (const body of ['shoe', 'tip']) {
    const result = await studio.call('simulate', {
      revision,
      steps: 1,
      certificate: {
        fiber: { entity: 'brush', body, link: 1 },
        tick: 1,
        check: !!process.env.TEST_LEAN,
      },
    })
    const packet = JSON.parse(await readFile(result.certificate!.observations, 'utf8'))
    assert.equal(packet.fiber.body, body)
    assert.equal(!!packet.fiber.entry, body === 'tip')
    if (process.env.TEST_LEAN) assert.equal(result.certificate!.status, 'verified')
  }
})
