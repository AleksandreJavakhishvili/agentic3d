import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  evaluate,
  openPhysics,
  openStudio,
  sceneSchema,
  type RayQuery,
  type ShapeCast,
} from '../src/sdk.js'
import { verifyOfflineWin } from './offline-win.js'
import example from '../examples/physics.json' with { type: 'json' }

const ray: RayQuery = {
  space: 'local',
  from: 'mount',
  origin: [1, 2, 0],
  direction: [1, 0, 0],
  maxDistance: 20,
}
const cast: ShapeCast = {
  ...ray,
  shape: { type: 'box', halfExtents: [2, 1, 3], rotation: [0, 90, 0] },
  verify: true,
}
const box = { shape: 'box', dimensions: [2, 2, 2], material: 'brass' }
function scanner(backend: string) {
  return {
    ...example,
    parts: {
      mount: { ...box, dimensions: [5, 2, 2], position: [0, 0, 0] },
      east: { ...box, position: [12, 2, 0] },
      north: { ...box, position: [-2, 12, 0] },
      player: { ...box, position: [-10, -10, 0] },
    },
    physics: {
      backend,
      dt: 0.01,
      gravity: [0, 0, 0],
      bodies: {
        mount: { shape: 'box', type: 'kinematic' },
        east: { shape: 'box', type: 'fixed' },
        north: { shape: 'box', type: 'fixed' },
        player: { shape: 'box', type: 'dynamic' },
      },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.mount.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 90] },
          ],
        },
      ],
    },
    game: {
      mode: 'sandbox',
      player: 'player',
      instructions: 'Watch the scanner turn toward the north block.',
      goal: 1,
      entities: {},
      rules: [
        {
          on: { type: 'timer', ticks: 50 },
          probe: { kind: 'ray', query: ray, expect: 'hit', target: 'north' },
          actions: [{ type: 'score', amount: 1 }],
        },
      ],
    },
  }
}
const demo = { inputs: [{ x: 0, y: 0, ticks: 100 }] }
function near(x: number, y: number) {
  assert.ok(Math.abs(x - y) < 1e-4, x + ' vs ' + y)
}
for (const backend of ['native', 'rapier']) {
  test(
    backend + ' mounted ray and volume follow the current pose without mutating query inputs',
    async (t) => {
      const world = await openPhysics(evaluate(scanner(backend)))
      t.after(() => world.free())
      const before = structuredClone([ray, cast])
      assert.equal(world.castRays([ray])[0]?.body, 'east')
      near(world.castShapes([cast])[0]!.distance, 7)
      for (let i = 0; i < 50; i++) world.step()
      assert.equal(world.castRays([ray])[0], null)
      for (let i = 0; i < 50; i++) world.step()
      const [local, legacy, explicit] = world.castRays([
        ray,
        { ...ray, space: undefined },
        { ...ray, space: 'world' },
      ])
      assert.equal(local?.body, 'north')
      near(local!.distance, 10)
      near(local!.point[0], -2)
      near(local!.point[1], 11)
      near(local!.normal[1], -1)
      assert.equal(legacy?.body, 'east')
      assert.deepEqual(legacy, explicit)
      const {
        castHits: [hit, watch],
        castMisses,
      } = world.castReport([cast, { ...cast, durationSeconds: 2 }, { ...cast, maxDistance: 6 }])
      for (const h of [hit, watch]) {
        assert.equal(h?.body, 'north')
        near(h!.distance, 7)
        near(h!.center[0], -2)
        near(h!.center[1], 8)
        assert.equal(h!.order?.status, 'first')
      }
      near(watch!.timeSeconds!, 0.7)
      assert.equal(castMisses?.[2]?.status, 'separated')
      const [overlap] = world.castShapes([
        { ...cast, maxDistance: 0, direction: undefined, origin: [9, 2, 0] },
      ])
      assert.equal(overlap?.initialContact, true)
      assert.deepEqual([ray, cast], before)
    },
  )
  test(backend + ' fitted compound sweeps translate all members in root axes', async (t) => {
    const frame = evaluate({
      ...example,
      parts: {
        root: { ...box, position: [0, 0, 0], rotation: [0, 0, 90] },
        tip: { ...box, parent: 'root', position: [0, 5, 0], rotation: [0, 0, 90] },
        target: { ...box, position: [-8, 10, 0] },
      },
      physics: {
        backend,
        bodies: {
          root: { type: 'fixed', shape: 'box', compound: { tip: 'box' } },
          target: { type: 'fixed', shape: 'box' },
        },
      },
    })
    const world = await openPhysics(frame)
    t.after(() => world.free())
    const [hit] = world.castReport([{ ...ray, from: 'root', origin: [0, 3, 0], verify: true }]).castHits
    assert.equal(hit?.sourcePart, 'tip')
    assert.equal(hit?.body, 'target')
    near(hit!.distance, 8)
    assert.equal(hit?.order?.status, 'first')
  })
}

test('local queries require a named source, including in sandbox rules', async (t) => {
  const scene = scanner('native')
  const w = await openPhysics(evaluate(scene))
  t.after(() => w.free())
  assert.throws(() => w.castRays([{ ...ray, from: undefined }]), /Local queries require from/)
  assert.throws(() => w.castShapes([{ ...cast, from: undefined }]), /Local queries require from/)
  scene.game.rules[0].probe.query = { ...ray, from: undefined }
  assert.throws(() => sceneSchema.parse(scene), /Local queries require from/)
})

test('agent traces and action guards see the same rotating frame', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  const { revision } = await studio.call('replace', {
    base,
    label: 'Scanner',
    scene: sceneSchema.parse(scanner('native')),
  })
  const trace = await studio.call('trace_game', {
    revision,
    ...demo,
    rays: [ray],
    casts: [cast],
    stride: 50,
  })
  assert.deepEqual(
    trace.samples.map((s) => s.hits?.[0]?.body),
    ['east', undefined, 'north'],
  )
  assert.deepEqual(
    trace.samples.map((s) => s.castHits?.[0]?.body),
    ['east', undefined, 'north'],
  )
  assert.equal(trace.rules[0].probe, 1)
  assert.equal(trace.rules[0].fired, 1)
  assert.equal(trace.samples.at(-1)?.score, 1)
})

test(
  'offline replay samples a rotating sensor in the packaged game',
  { skip: !process.env.TEST_CHROME },
  async (t) => {
    await verifyOfflineWin(t, evaluate(scanner('native')), demo)
  },
)

test('fans preserve signed angular order, range, filters and vertical scan axes', async (t) => {
  const scene = scanner('native')
  const parts = { ...scene.parts }
  const bodies = { ...scene.physics.bodies }
  for (const [name, position] of Object.entries({
    east: [12, 0, 0],
    north: [0, 12, 0],
    west: [-12, 0, 0],
    south: [0, -12, 0],
    upper: [0, 0, 12],
    lower: [0, 0, -12],
  })) {
    Object.assign(parts, { [name]: { ...box, position } })
    Object.assign(bodies, { [name]: { type: 'fixed', shape: 'box' } })
  }
  const world = await openPhysics(evaluate({ ...scene, parts, physics: { ...scene.physics, bodies } }))
  t.after(() => world.free())
  const fan = { ...ray, origin: undefined, count: 3, arcDegrees: 180, maxDistance: 11 }
  const names = (hits: ReturnType<typeof world.castRays>) => hits.map((hit) => hit?.body)
  assert.deepEqual(names(world.castRays(fan)), ['south', 'east', 'north'])
  assert.deepEqual(names(world.castRays({ ...fan, axis: [0, 1, 0] })), ['upper', 'east', 'lower'])
  assert.deepEqual(names(world.castRays({ ...fan, count: 4, arcDegrees: 360 })), [
    'east',
    'north',
    'west',
    'south',
  ])
  assert.deepEqual(names(world.castRays({ ...fan, exclude: ['east'] })), ['south', undefined, 'north'])
  assert.deepEqual(world.castRays({ ...fan, maxDistance: 10.99 }), [null, null, null])
  for (let i = 0; i < 100; i++) world.step()
  assert.deepEqual(names(world.castRays(fan)), ['east', 'north', 'west'])
  assert.deepEqual(names(world.castRays({ ...fan, axis: [0, 1, 0] })), ['upper', 'north', 'lower'])
  assert.throws(() => world.castRays({ ...fan, count: 129 }))
  assert.throws(() => world.castRays({ ...fan, arcDegrees: 0 }))
  assert.throws(() => world.castRays({ ...fan, axis: [1, 0, 0] }))
})

test('simulate and trace_game expand mounted fans and charge the full output budget', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  const { revision } = await studio.call('replace', {
    base,
    label: 'Fan',
    scene: sceneSchema.parse(scanner('native')),
  })
  const rays = { ...ray, count: 5, arcDegrees: 90 }
  const sim = await studio.call('simulate', { revision, steps: 100, stride: 50, rays })
  const trace = await studio.call('trace_game', { revision, ...demo, stride: 50, rays })
  assert.deepEqual(
    sim.frames.map((f) => f.hits),
    trace.samples.map((f) => f.hits),
  )
  assert.deepEqual(
    trace.samples.map((f) => f.hits?.[2]?.body),
    ['east', undefined, 'north'],
  )
  assert.ok(trace.samples.every((f) => f.hits?.length === 5))
  const large = { ...rays, count: 128 }
  await assert.rejects(
    studio.call('simulate', { revision, steps: 160, stride: 1, rays: large }),
    /Too many poses/,
  )
  await assert.rejects(
    studio.call('trace_game', { revision, ...demo, stride: 1, rays: large }),
    /Too many watched poses/,
  )
})

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' sparse stops reproduce the first matching fan slot from consecutive ticks',
    async (t) => {
      const studio = openStudio()
      t.after(() => studio.close())
      const { revision: base } = await studio.call('inspect', {})
      const { revision } = await studio.call('replace', {
        base,
        label: 'Sweep',
        scene: sceneSchema.parse(scanner(backend)),
      })
      const rays = { ...ray, count: 5, arcDegrees: 90 }
      const dense = await studio.call('simulate', { revision, rays, steps: 100, stride: 1 })
      const rows = dense.frames.map((f) => f.hits!)
      for (const index of ['any', 2] as const)
        for (const phase of ['enter', 'exit', 'change', 'hit', 'miss'] as const) {
          let slot = -1
          const tick = rows.findIndex((row, i) => {
            if (!i) return false
            slot = row.findIndex((hit, j) => {
              if (index !== 'any' && j !== index) return false
              const prev = rows[i - 1][j]
              switch (phase) {
                case 'hit':
                  return !!hit
                case 'miss':
                  return !hit
                case 'enter':
                  return !prev && !!hit
                case 'exit':
                  return !!prev && !hit
                case 'change':
                  return prev?.body !== hit?.body
              }
            })
            return slot !== -1
          })
          assert.ok(tick > 0 && tick < 100)
          const stop = { kind: 'ray' as const, phase, index }
          const result = await studio.call('simulate', { revision, rays, steps: 100, stride: 100, stop })
          const trace = await studio.call('trace_game', { revision, rays, ...demo, stride: 100, stop })
          assert.deepEqual(result.breakpoint, {
            ...stop,
            index: slot,
            tick,
            previous: rows[tick - 1][slot],
            current: rows[tick][slot],
          })
          assert.deepEqual(trace.breakpoint, result.breakpoint)
          assert.deepEqual(
            result.frames.map((f) => f.step),
            [0, tick],
          )
          assert.deepEqual(
            trace.samples.map((f) => f.tick),
            [0, tick],
          )
          assert.deepEqual(trace.samples.at(-1)?.hits, rows[tick])
        }
      await assert.rejects(
        studio.call('trace_game', {
          revision,
          rays,
          ...demo,
          stop: { kind: 'ray', phase: 'enter', index: 5 },
        }),
        /Missing rays entry/,
      )
      await assert.rejects(
        studio.call('simulate', {
          revision,
          steps: 1,
          stop: { kind: 'ray', phase: 'hit', index: 'any' },
        }),
        /Missing rays entry/,
      )
    },
  )
}

test('withinMm uses inclusive distance and keeps both raw readings for a threshold crossing', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('inspect', {})
  const fixture = scanner('native')
  const scene = sceneSchema.parse({
    ...fixture,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.mount.position',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [5, 0, 0] },
          ],
        },
      ],
    },
  })
  const { revision } = await studio.call('replace', { base, label: 'Approach', scene })
  const args = { revision, steps: 100, stride: 100, rays: [ray, ray], casts: [cast, cast] }
  for (const kind of ['ray', 'cast'] as const) {
    const withinMm = kind === 'ray' ? 8 : 5
    const result = await studio.call('simulate', {
      ...args,
      stop: { kind, index: 'any', phase: 'enter', withinMm },
    })
    const hit = result.breakpoint
    assert.ok(hit?.kind === kind)
    assert.equal(hit.index, 0)
    assert.equal(hit.tick, 40)
    assert.equal(hit.previous?.body, 'east')
    assert.equal(hit.current?.body, 'east')
    assert.ok(hit.previous.distance > withinMm)
    assert.equal(hit.current.distance, withinMm)
    if (kind === 'cast') assert.equal(result.frames.at(-1)?.castHits?.[1]?.order?.status, 'first')
  }
})

test('prepared readers snapshot inputs but track live poses, filters, and world lifetime', async (t) => {
  const world = await openPhysics(evaluate(scanner('native')))
  t.after(() => world.free())
  const input = structuredClone(ray)
  const volume = structuredClone(cast)
  const scan = world.prepareRays({ ...input, count: 3, arcDegrees: 40 })
  const sweep = world.prepareShapes([volume])
  input.direction[0] = -1
  volume.maxDistance = 0
  const first = scan()
  assert.equal(first[1]?.body, 'east')
  first[1]!.point[0] = 999
  assert.deepEqual(scan()[1], world.castRays([ray])[0])
  assert.deepEqual(sweep(), world.castShapes([cast]))
  world.setCollisions('mount', [])
  assert.equal(scan()[1], null)
  assert.equal(sweep()[0], null)
  world.setCollisions('mount')
  for (let i = 0; i < 100; i++) world.step()
  assert.equal(scan()[1]?.body, 'north')
  assert.equal(sweep()[0]?.body, 'north')
  world.enable('north', false)
  assert.equal(scan()[1], null)
  assert.equal(sweep()[0], null)
  world.free()
  assert.throws(scan, /freed/)
  assert.throws(sweep, /freed/)
})
