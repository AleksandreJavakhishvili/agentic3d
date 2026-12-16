import './isolated.js'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Euler, Matrix4, Vector3 } from 'three'
import { surfaceGap } from '../src/surface-gap.js'
import { openStudio, evaluate, auditGlbGaps, glb, optimizeMotion } from '../src/sdk.js'
import tea from '../examples/subdivision.json' with { type: 'json' }
import example from '../examples/mesh.json' with { type: 'json' }

function close(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-8, a + ' vs ' + b)
}
function triangles(a: number[], b: number[], expected: number) {
  const mesh = (positions: number[]) => ({ positions, indices: [0, 1, 2] })
  const part = (mesh: string) => ({ mesh, material: 'clay', matrix: new Matrix4().toArray() })
  const model = { objects: { a: part('a'), b: part('b') }, meshes: { a: mesh(a), b: mesh(b) } }
  for (const [first, second] of [
    ['a', 'b'],
    ['b', 'a'],
  ]) {
    const gap = surfaceGap(model, first, second)
    close(gap.distance, expected)
    close(new Vector3(...gap.first.point).distanceTo(new Vector3(...gap.second.point)), expected)
  }
}
test('exact surface witnesses include edge interiors, face interiors and coplanar contacts', () => {
  const floor = [-3, -3, 0, 3, -3, 0, 0, 3, 0]
  triangles(floor, [0, 0, 2, 0, 1, 3, 1, 0, 3], 2)
  triangles(floor, [0, 0, 2, 0, 0, -1, 5, 5, -2], 0)
  triangles([-2, 0, 0, 2, 0, 0, 0, -1, -1], [0, -2, 2, 0, 2, 2, 1, 1, 3], 2)
  triangles(floor, [-3, 2, 0, 3, 2, 0, 0, -5, 0], 0)
  triangles(floor, [3, 3, 0, 3, 4, 0, 4, 3, 0], Math.sqrt(7.2))
})

const block = { shape: 'box', dimensions: [2, 2, 2], position: [0, 0, 0], material: 'clay' }
const fixture = {
  ...example,
  parts: {
    parent: { ...block, dimensions: [5, 2, 3], rotation: [0, 0, 90] },
    child: { ...block, parent: 'parent', position: [4, 0, 0] },
    stand: { ...block, position: [0, 10, 0] },
  },
}
test('fit converts world displacement to parent coordinates and verifies the complete patch', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Fit',
    scene: JSON.parse(JSON.stringify(fixture)),
  })
  const pair = { first: 'child', second: 'stand' }
  const plan = await studio.call('surface_gap', {
    ...pair,
    changes: { parts: { child: { dimensions: [4, 2, 2] }, stand: { position: [0, 12, 0] } } },
    targetGap: 0.25,
  })
  close(plan.distance, 5)
  close(plan.fit!.verified.distance, 0.25)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  const saved = await studio.call('edit', { base: revision, label: 'Seat', changes: plan.fit!.changes })
  close(saved.scene.parts!.child.position[0], 8.75)
  close((await studio.call('surface_gap', pair)).distance, 0.25)
  close((await studio.call('surface_gap', { ...pair, revision })).distance, 4)
  const seat = await studio.call('surface_gap', { ...pair, targetGap: 0 })
  close(seat.fit!.verified.distance, 0)
  await assert.rejects(
    studio.call('surface_gap', { first: 'parent', second: 'child', targetGap: 0 }),
    /parent/,
  )
  await assert.rejects(studio.call('surface_gap', { ...pair, targetGap: 1 }), /smaller/)
  await assert.rejects(studio.call('surface_gap', { ...pair, first: 'stand' }), /different/)
  await assert.rejects(studio.call('surface_gap', { ...pair, first: 'missing' }), /Unknown/)
})
test('nested shells retain their unsigned gap and refined tea service meets its ground', () => {
  const scene = { ...fixture, parts: { outer: { ...block, dimensions: [10, 10, 10] }, inner: block } }
  close(surfaceGap(evaluate(scene).model, 'outer', 'inner').distance, 4)
  close(surfaceGap(evaluate(tea).model, 'cupFoot', 'ground').distance, 0)
})
test('animation samples evaluated surfaces and refuses to fit an animated pose', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = {
    ...fixture,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.stand.position',
          keys: [
            { time: 0, value: [0, 10, 0] },
            { time: 1, value: [0, 6, 0] },
          ],
        },
      ],
    },
  }
  await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Approach',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const args = { first: 'stand', second: 'child', time: 0.5 }
  close((await studio.call('surface_gap', args)).distance, 2)
  await assert.rejects(studio.call('surface_gap', { ...args, targetGap: 0 }), /static/)
})

test('rotated boxes with coplanar side faces agree with analytic local gaps', () => {
  for (let i = 0; i < 100; i++) {
    const rotation = [i * 5.2, 2.13 * i, -3.18 * i]
    const offset = [i % 7, 2 + (i % 5), 3 + (i % 9)],
      dimensions = [1.6, 3.2, 2.78]
    const expected = Math.hypot(...offset.map((v, j) => Math.max(0, v - dimensions[j])))
    const box = { ...block, rotation, dimensions }
    const position = new Vector3(...offset)
      .applyEuler(new Euler(...rotation.map((a) => (a * Math.PI) / 180)))
      .toArray()
    const { model } = evaluate({ ...example, parts: { one: box, two: { ...box, position } } })
    const gap = surfaceGap(model, 'one', 'two')
    close(gap.distance, expected)
  }
})

test('audit detects a temporary separation even when both endpoints pass', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Lift',
    scene: JSON.parse(
      JSON.stringify({
        ...fixture,
        animation: {
          duration: 1,
          tracks: [
            {
              target: 'parts.stand.position',
              keys: [
                { time: 0, value: [0, 6, 0] },
                { time: 0.5, value: [0, 10, 0] },
                { time: 1, value: [0, 6, 0] },
              ],
            },
          ],
        },
      }),
    ),
  })
  const pairs = [
    { first: 'stand', second: 'child', max: 2.01 },
    { first: 'parent', second: 'child', min: 0.49, max: 0.51 },
  ]
  const result = await studio.call('audit_gaps', { pairs, times: [0, 0.25, 0.5, 0.75, 1], revision })
  assert.equal(result.passed, false)
  assert.deepEqual(
    result.results.map((r) => r.failures),
    [1, 0],
  )
  const lift = result.results[0]
  assert.equal(lift.firstFailure?.sample, 0.5)
  assert.deepEqual(await studio.call('audit_gaps', { pairs, times: [0, 1], maxStep: 0.25 }), result)
  close(lift.farthest!.distance, 4)
  close(lift.closest!.distance, 0)
  assert.equal((await studio.call('audit_gaps', { pairs, times: [0, 1] })).passed, true)
  assert.equal(
    (await studio.call('audit_gaps', { pairs, changes: { parts: { child: { position: [8, 0, 0] } } } }))
      .passed,
    false,
  )
  assert.equal((await studio.call('inspect', {})).revision, revision)
  for (const times of [[0.5, 0], [0, 0], [61], []])
    await assert.rejects(studio.call('audit_gaps', { pairs, times }))
  await assert.rejects(studio.call('audit_gaps', { pairs: [{ ...pairs[0], min: 4 }] }), /Minimum/)
  await assert.rejects(
    studio.call('audit_gaps', { pairs, times: [0], replay: { inputs: [], ticks: [0] } }),
    /Choose/,
  )
})

test('audit streams the physics world and matches a frozen marble pose', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = (await import('../examples/physics.json', { with: { type: 'json' } })).default
  await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Marble',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const pair = { first: 'marble', second: 'tray', min: 40 }
  const check = await studio.call('audit_gaps', { pairs: [pair], times: [0, 0.05, 0.08] })
  const hit = check.results[0].firstFailure!
  assert.equal(hit.sample, 0.05)
  close(check.results[0].farthest!.distance, 44)
  close(
    hit.distance,
    (
      await studio.call('surface_gap', {
        first: 'marble',
        second: 'tray',
        freeze: true,
        time: hit.sample,
      })
    ).distance,
  )
})

test('audit samples the player against scenery at requested sandbox ticks', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = (await import('../examples/orchard.json', { with: { type: 'json' } })).default
  await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Play',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const pair = { first: 'moon', second: 'south' }
  const inputs = [{ x: 0, y: 1, ticks: 60 }]
  const pairs = [{ ...pair, min: 0 }]
  const result = await studio.call('audit_gaps', { pairs, replay: { inputs, ticks: [0, 60] } })
  assert.equal(result.axis, 'tick')
  const replay = { inputs, ticks: [0, 11, 60] }
  const dense = await studio.call('audit_gaps', { pairs, replay, maxStep: 10 })
  assert.deepEqual(dense.samples, [0, 6, 11, 21, 31, 40, 50, 60])
  await assert.rejects(studio.call('audit_gaps', { pairs, replay, maxStep: 0.5 }), /whole ticks/)
  assert.equal(result.passed, true)
  const { closest, farthest } = result.results[0]
  assert.ok(farthest!.distance > closest!.distance)
  for (const w of [closest!, farthest!])
    close(
      w.distance,
      (await studio.call('surface_gap', { ...pair, replay: { inputs, tick: w.sample } })).distance,
    )
  await assert.rejects(studio.call('audit_gaps', { pairs, replay: { inputs, ticks: [61] } }), /ticks/)
})

test('GLB clearance detects a shortcut through a rigid obstacle and rejects the smaller bake', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = {
    ...example,
    parts: { moving: block, obstacle: block },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.moving.position',
          keys: [
            { time: 0, value: [-6, 0, 0] },
            { time: 0.5, value: [0, 6, 0] },
            { time: 1, value: [6, 0, 0] },
          ],
        },
      ],
    },
  }
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Detour',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const pairs = [{ first: 'moving', second: 'obstacle', min: 1 }]
  const gaps = { pairs, hz: 8 }
  assert.equal(
    (await studio.call('audit_gaps', { revision, pairs, times: [0, 1], maxStep: 1 / 8 })).passed,
    true,
  )
  const options = { motion: { fps: 1 }, shot: false }
  const coarse = await studio.call('audit_glb_gaps', { ...options, ...gaps, revision })
  assert.equal(coarse.passed, false)
  const hit = coarse.results[0].closest!
  assert.equal(hit.distance, 0)
  assert.ok(hit.sample > 0 && hit.sample < 1)
  const bytes = await glb(evaluate(scene), options)
  assert.deepEqual(coarse, {
    revision,
    ...(await auditGlbGaps(bytes, gaps, new WebAssembly.Module(readFileSync(rigidWasmFile)))),
  })
  const chosen = await studio.call('optimize_motion', { revision, candidates: [1, 2], gaps })
  assert.equal(chosen.selected?.options.motion.fps, 2)
  assert.deepEqual(
    chosen.results.map((r) => r.passed),
    [false, true],
  )
  const rejected = await studio.call('optimize_motion', { revision, candidates: [1], gaps })
  assert.equal(rejected.selected, null)
})

test('interval clearance catches a crossing missed by the grid and respects STEP holds', async (t) => {
  const scene = {
    ...example,
    parts: { moving: block, obstacle: block },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.moving.position',
          keys: [
            { time: 0, value: [-5, 0, 0] },
            { time: 1, value: [15, 0, 0] },
          ],
        },
      ],
    },
  }
  const frame = evaluate(scene)
  const bytes = await glb(frame, { motion: { fps: 1 }, shot: false })
  const gaps = { pairs: [{ first: 'moving', second: 'obstacle', min: 0.1 }], hz: 2, continuous: true }
  assert.equal((await auditGlbGaps(bytes, { ...gaps, continuous: false })).passed, true)
  const limited = await auditGlbGaps(bytes, { ...gaps, maxDepth: 0 })
  assert.equal(limited.passed, false)
  assert.equal(limited.continuous?.results[0].status, 'unresolved')
  const report = await auditGlbGaps(bytes, gaps)
  assert.equal(report.passed, false)
  const hit = report.continuous!.results[0]
  assert.equal(hit.status, 'violation')
  assert.equal(hit.witness?.sample, 0.25)
  assert.ok(hit.witness!.distance < 0.1)
  assert.deepEqual(
    report,
    await auditGlbGaps(bytes, gaps, new WebAssembly.Module(readFileSync(rigidWasmFile))),
  )
  const held = await glb(frame, { motion: { fps: 1, interpolation: 'STEP' }, shot: false })
  assert.equal((await auditGlbGaps(held, gaps)).passed, true)
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Crossing',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const optimized = await studio.call('optimize_motion', {
    revision,
    candidates: [1],
    gaps,
    maxRefinements: 2,
  })
  assert.ok(optimized.results.length > 1 && optimized.results.length <= 3)
  assert.equal(optimized.selected, null)
  assert.ok('gaps' in optimized.results[0])
  assert.equal(optimized.results[0].gaps?.continuous?.results[0].status, 'violation')
})
test('interval clearance follows the parent arc', async () => {
  const frame = evaluate({
    ...example,
    parts: {
      pivot: block,
      moving: { ...block, parent: 'pivot', position: [10, 0, 0] },
      obstacle: { ...block, position: [8.660254, 5, 0] },
      anchor: { ...block, dimensions: [0.1, 0.1, 0.1], position: [-8.660254, -5, 0] },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.pivot.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 120] },
          ],
        },
      ],
    },
  })
  const bytes = await glb(frame, { motion: { fps: 1 }, shot: false })
  const report = await auditGlbGaps(bytes, {
    pairs: [
      { first: 'moving', second: 'obstacle', min: 0.1 },
      { first: 'moving', second: 'anchor', max: 18.6 },
    ],
    hz: 2,
    continuous: true,
  })
  assert.equal(report.results[1].failures, 0)
  assert.equal(report.continuous?.results[1].status, 'violation')
  assert.equal(report.results[0].failures, 0)
  assert.equal(report.continuous?.results[0].status, 'violation')
})

test('repair two shortcuts with source keys and reproduce the smallest passing export', async (t) => {
  const scene = {
    ...example,
    parts: { moving: block, obstacle: block },
    animation: {
      duration: 5,
      tracks: [
        {
          target: 'parts.moving.position',
          keys: [
            { time: 0, value: [-8, 0, 0] },
            { time: 1, value: [-6, 0, 0] },
            { time: 1.5, value: [0, 6, 0] },
            { time: 2, value: [6, 0, 0] },
            { time: 3, value: [6, 0, 0] },
            { time: 3.5, value: [0, -6, 0] },
            { time: 4, value: [-6, 0, 0] },
            { time: 5, value: [-8, 0, 0] },
          ],
        },
      ],
    },
  }
  const frame = evaluate(scene)
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Two bends',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const options = {
    candidates: [1, 2],
    maxRefinements: 2,
    gaps: { hz: 2, continuous: true, pairs: [{ first: 'moving', second: 'obstacle', min: 1 }] },
    trajectory: { objects: ['moving'], hz: 12, toleranceMm: 0.001 },
  }
  const { revision: rev, ...result } = await studio.call('optimize_motion', { revision, ...options })
  assert.equal(rev, revision)
  assert.deepEqual(
    result.results.map((r) => r.passed),
    [false, true, false, true],
  )
  assert.deepEqual(result.selected?.options.motion.extraTimes, [1.5, 3.5])
  assert.equal(result.selected?.options.motion.fps, 1)
  const dense = result.results[1]
  assert.ok('bytes' in dense && result.selected!.bytes < dense.bytes)
  const bytes = await glb(frame, result.selected!.options)
  const audit = await auditGlbGaps(bytes, options.gaps)
  assert.equal(audit.sha256, result.selected!.sha256)
  assert.equal(audit.continuous?.passed, true)
  const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
  const other = await optimizeMotion(frame, options, wasm)
  assert.deepEqual(other.selected, result.selected)
  assert.equal((await studio.call('inspect', {})).revision, revision)
  for (const extraTimes of [[1], [5], [1.5, 1.5 + 1e-10], [6]]) {
    await assert.rejects(glb(frame, { motion: { fps: 1, extraTimes } }), /distinct/)
  }
  await assert.rejects(
    optimizeMotion(frame, { ...options, gaps: undefined, trajectory: undefined }),
    /Specify gaps/,
  )
})
