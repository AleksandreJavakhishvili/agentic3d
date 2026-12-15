import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics, openStudio, sceneSchema, type RayQuery } from '../src/sdk.js'
import example from '../examples/mesh-clearance.json' with { type: 'json' }
import { traceGame } from '../src/game/trace.js'
import { verifyOfflineWin } from './offline-win.js'
import switchline from '../examples/switchline.json' with { type: 'json' }

const down: RayQuery = { origin: [0, 0, 10], direction: [0, 0, -3], maxDistance: 20 }
const mesh: RayQuery = { ...down, surface: 'mesh' }
function near(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b)
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' mesh rays pass through openings and honor filters and inclusive range', async (t) => {
    const frame = evaluate({ ...example, physics: { ...example.physics, backend } })
    const w = await openPhysics(frame)
    t.after(() => w.free())
    const [box, tray, miss, ring, short] = w.castRays([
      down,
      mesh,
      { ...mesh, exclude: ['tray'] },
      { ...mesh, origin: [10, 0, 10], maxDistance: 8 },
      { ...mesh, maxDistance: 15.99 },
    ])
    assert.equal(box?.body, 'form')
    assert.equal(box?.distance, 8)
    assert.equal(box?.triangle, undefined)
    assert.equal(tray?.body, 'tray')
    assert.equal(tray?.distance, 16)
    assert.equal(miss, null)
    assert.equal(ring?.body, 'form')
    assert.ok(Number.isInteger(ring?.triangle))
    assert.equal(short, null)
    const fan = w.prepareRays({
      ...mesh,
      direction: [1, 0, 0],
      origin: [0, 0, 0],
      count: 4,
      arcDegrees: 360,
    })
    for (const hit of fan()) near(hit!.distance, 8)
    w.enable('form', false)
    assert.deepEqual(fan(), [null, null, null, null])
  })
  test(backend + ' mesh rays track a rotated nonuniformly scaled sloping surface', async (t) => {
    // Local plane z=x is stretched by (4,6,2), then turned 90 degrees about Z.
    const frame = evaluate({
      ...example,
      generator: 'assembly',
      parameters: {},
      assets: {
        slope: { positions: [-1, -1, -1, 1, -1, 1, 1, 1, 1, -1, 1, -1], indices: [0, 1, 2, 0, 2, 3] },
      },
      parts: {
        panel: {
          shape: 'mesh',
          asset: 'slope',
          dimensions: [4, 6, 2],
          material: 'slate',
          position: [0, 0, 0],
          rotation: [0, 0, 90],
        },
      },
      physics: {
        backend,
        gravity: [0, 0, 0],
        dt: 0.01,
        bodies: { panel: { type: 'dynamic', shape: 'box', velocity: [0, 0, 100] } },
      },
    })
    const w = await openPhysics(frame)
    t.after(() => w.free())
    const read = w.prepareRays([{ ...mesh, origin: [1, 1, 10] }])
    const sweep = w.prepareShapes([
      { ...mesh, origin: [1, 1, 10], shape: { type: 'sphere', radius: 0.5 } },
    ])
    near(sweep()[0]!.distance, 9.5 - Math.sqrt(5) / 4)
    const hit = read()[0]!
    near(hit.distance, 9.5)
    near(hit.normal[0], 0)
    near(hit.normal[1], -1 / Math.sqrt(5))
    near(hit.normal[2], 2 / Math.sqrt(5))
    w.step()
    near(read()[0]!.distance, 8.5)
    near(sweep()[0]!.distance, 8.5 - Math.sqrt(5) / 4)
  })
}
test('simulate exposes triangle hits and rejects continuous mesh sweeps', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  await studio.call('replace', { base, label: 'Clearance', scene: sceneSchema.parse(example) })
  const result = await studio.call('simulate', { steps: 0, rays: [down, mesh] })
  assert.equal(result.frames[0].hits?.[1]?.body, 'tray')
  assert.ok(Number.isInteger(result.frames[0].hits?.[1]?.triangle))
  await assert.rejects(
    openPhysics(evaluate(example), { rayTransit: { rays: [mesh], index: 0 } }),
    /collider surfaces/,
  )
})
const inputs = [{ x: 0, y: 0, action: true, ticks: 1 }]
const [x, y, z] = switchline.parts.orb.position
const orbRay: RayQuery = { ...mesh, origin: [x, y, z + 8] }
const orbCast = { ...orbRay, shape: { type: 'sphere' as const, radius: 0.25 } }
function meshGame(cast = false) {
  return evaluate({
    ...switchline,
    game: {
      ...switchline.game,
      goal: 1,
      rules: [
        {
          on: { type: 'action' },
          probe: {
            kind: cast ? 'cast' : 'ray',
            query: cast ? orbCast : orbRay,
            target: 'orb',
            expect: 'hit',
          },
          actions: [{ type: 'score', amount: 1 }],
        },
      ],
    },
  })
}
test('game rule probes and replay rays report the same triangle', async () => {
  const result = await traceGame(meshGame(), {
    inputs,
    offset: 0,
    limit: 10,
    stride: 1,
    rays: [orbRay],
  })
  const rule = result.timeline.find((e) => e.kind === 'rule')
  assert.ok(rule?.probe?.status === 'hit')
  assert.equal(rule.decision, 'fired')
  assert.equal(rule.probe.hit.body, 'orb')
  assert.ok('triangle' in rule.probe.hit && Number.isInteger(rule.probe.hit.triangle))
  assert.ok(result.timeline.some((e) => e.kind === 'event' && e.type === 'won'))
  assert.deepEqual(rule.probe.hit, result.samples.at(-1)?.hits?.[0])
})
test('mesh probe rules run in a disconnected browser', { skip: !process.env.TEST_CHROME }, async (t) =>
  verifyOfflineWin(t, meshGame(), { inputs }),
)

test('game mesh casts agree with replay samples', async () => {
  const result = await traceGame(meshGame(true), {
    inputs,
    offset: 0,
    limit: 10,
    stride: 1,
    casts: [orbCast],
  })
  const rule = result.timeline.find((e) => e.kind === 'rule')
  assert.ok(rule?.probe?.status === 'hit')
  assert.equal(rule.decision, 'fired')
  assert.ok(Number.isInteger(rule.probe.hit.triangle))
  assert.deepEqual(rule.probe.hit, result.samples.at(-1)?.castHits?.[0])
})
test('mesh cast rules run in a disconnected browser', { skip: !process.env.TEST_CHROME }, async (t) =>
  verifyOfflineWin(t, meshGame(true), { inputs }),
)
