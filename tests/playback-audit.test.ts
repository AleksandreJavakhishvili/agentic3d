import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import {
  auditGlbSupport,
  auditGlbMotion,
  optimizeMotion,
  evaluate,
  glb,
  openStudio,
} from '../src/sdk.js'
import { sha256 } from '../src/digest.js'
import animation from '../examples/animation.json' with { type: 'json' }
import scores from '../benchmarks/sway/scores.json' with { type: 'json' }

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const checks = {
  chains: ['left', 'right'].map((side) =>
    ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((s) => side + s),
  ),
  planted: ['leftBoot', 'leftSole', 'rightBoot', 'rightSole'],
  loop: ['body', 'head', 'leftEye', 'rightEye'],
}
for (const id of ['agentic3d', 'blender'] as const) {
  test('Rust and WASM match independent playback of ' + id, async () => {
    const data = readFileSync(new URL('../benchmarks/sway/' + id + '/result.glb', import.meta.url))
    for (const module of [undefined, wasm]) {
      const result = await auditGlbMotion(data, checks, module)
      assert.equal(result.sha256, scores[id].sha256)
      assert.equal(result.sampleCount, 481)
      assert.equal(result.passed, true)
      assert.equal(result.results.length, 12)
      const peak = Math.max(...result.results.map((r) => r.maxErrorMm))
      assert.ok(Math.abs(peak - scores[id].linkGapMm) < 1e-6)
      assert.ok(result.results.slice(4).every((r) => r.maxErrorMm < 1e-6))
    }
  })
}
const part = { shape: 'box', material: 'copper', dimensions: [1, 1, 1] }
const scene = {
  ...animation,
  parts: {
    rod: { ...part, dimensions: [20, 1, 1], position: [0, 0, 0] },
    a: { ...part, position: [-10, 0, 0] },
    b: { ...part, position: [10, 0, 0] },
  },
  animation: {
    duration: 1,
    loop: false,
    tracks: [
      {
        target: 'parts.rod.rotation',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 1, value: [0, 0, 90] },
        ],
      },
      {
        target: 'parts.a.position',
        keys: [
          { time: 0, value: [-10, 0, 0] },
          { time: 1, value: [0, -10, 0] },
        ],
      },
      {
        target: 'parts.b.position',
        keys: [
          { time: 0, value: [10, 0, 0] },
          { time: 1, value: [0, 10, 0] },
        ],
      },
    ],
  },
}
test('CLI/SDK command finds a between-key separation and preserves history', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'hinge',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const input = { revision, chains: [['a', 'rod', 'b']], motion: { fps: 1 }, shot: false }
  const coarse = await studio.call('audit_motion', { ...input, substeps: 1 })
  assert.ok(coarse.passed)
  const result = await studio.call('audit_motion', {
    ...input,
    substeps: 4,
    planted: ['a'],
    loop: ['rod'],
  })
  assert.equal(result.passed, false)
  assert.equal(result.sampleCount, 5)
  assert.equal(result.sha256, sha256(await glb(evaluate(scene), { motion: { fps: 1 }, shot: false })))
  const [gap, plant, loop] = result.results
  assert.equal(gap.failures, 3)
  assert.equal(gap.firstFailure, 0.25)
  assert.equal(gap.worstTime, 0.5)
  assert.ok(Math.abs(gap.maxErrorMm - (10 - Math.sqrt(50))) < 1e-5)
  assert.equal(plant.failures, 4)
  assert.equal(loop.firstFailure, 1)
  assert.equal(loop.failures, 1)
  const held = await studio.call('audit_motion', { ...input, motion: { fps: 1, interpolation: 'STEP' } })
  assert.ok(held.passed)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})
test('reject empty, ambiguous or missing measurements and static files', async () => {
  const f = evaluate(scene)
  const data = await glb(f, { motion: { fps: 1 } })
  await assert.rejects(auditGlbMotion(data, {}), /Choose/)
  await assert.rejects(auditGlbMotion(data, { chains: [['a', 'rod', 'a']] }), /distinct/)
  await assert.rejects(auditGlbMotion(data, { planted: ['missing'] }), /Missing mesh/)
  await assert.rejects(auditGlbMotion(await glb(f), { loop: ['rod'] }), /one animation/)
})

test('keeps the same physical link ends when the joint positions swap', async () => {
  const swap = {
    ...scene,
    animation: {
      ...scene.animation,
      tracks: [
        {
          target: 'parts.a.position',
          keys: [
            { time: 0, value: [-10, 0, 0] },
            { time: 1, value: [10, 0, 0] },
          ],
        },
        {
          target: 'parts.b.position',
          keys: [
            { time: 0, value: [10, 0, 0] },
            { time: 1, value: [-10, 0, 0] },
          ],
        },
      ],
    },
  }
  const bytes = await glb(evaluate(swap), { motion: { fps: 1, interpolation: 'STEP' } })
  const report = await auditGlbMotion(bytes, { chains: [['a', 'rod', 'b']] })
  assert.equal(report.passed, false)
  assert.equal(report.results[0].firstFailure, 1)
  assert.ok(Math.abs(report.results[0].maxErrorMm - 20) < 1e-6)
})

test('contact windows re-anchor after flight and check the floor even in swing', async () => {
  const clip = (height: number) =>
    glb(
      evaluate({
        ...scene,
        animation: {
          duration: 1,
          tracks: [
            {
              target: 'parts.a.position',
              interpolation: 'linear',
              keys: [
                [0, 0, 0.5],
                [0.25, 0, 0.5],
                [0.5, 5, height],
                [0.75, 10, 0.5],
                [1, 10, 0.5],
              ].map(([time, x, z]) => ({ time, value: [x, 0, z] })),
            },
          ],
        },
      }),
      { shot: false, motion: { fps: 4 } },
    )
  const stance = { object: 'a', start: 0, end: 0.25, ground: true }
  const options = {
    contacts: [stance, { ...stance, start: 0.75, end: 1 }],
    toleranceMm: 0.001,
    substeps: 1,
  }
  const data = await clip(4)
  const result = await auditGlbMotion(data, options)
  assert.ok(result.passed)
  assert.deepEqual(await auditGlbMotion(data, options, wasm), result)
  assert.equal(result.results[1].worstTime, 0.75)
  assert.equal(result.results.length, 3)
  const early = await auditGlbMotion(data, {
    ...options,
    contacts: [{ ...stance, start: 0.625, end: 1 }],
  })
  assert.equal(early.sampleCount, 6)
  assert.equal(early.results[0].firstFailure, 0.625)
  const sink = await auditGlbMotion(await clip(-2), options)
  assert.ok(!sink.passed)
  assert.equal(sink.results[2].firstFailure, 0.5)
  assert.ok(Math.abs(sink.results[2].maxErrorMm - 2.5) < 1e-5)
  for (const end of [1.1, 0.2, 0.25])
    await assert.rejects(
      auditGlbMotion(data, { contacts: [{ ...stance, start: 0.25, end }] }),
      /within clip/,
    )
})

test('waypoints catch a 20 mm shortfall even with perfectly stationary landings', async () => {
  const data = readFileSync(new URL('../benchmarks/sway/walk.glb', import.meta.url))
  const contacts = [{ object: 'leftSole', start: 1.5, end: 2, ground: true }]
  const waypoints = [
    { object: 'rightSole', time: 2, centerMm: [44, -170, 5] as [number, number, number] },
    { object: 'leftSole', time: 1.91, centerMm: [-44, -190, 5] as [number, number, number] },
  ]
  const result = await auditGlbMotion(data, { contacts, waypoints })
  assert.deepEqual(await auditGlbMotion(data, { contacts, waypoints }, wasm), result)
  assert.equal(result.passed, false)
  assert.ok(result.results.slice(0, -1).every((r) => !r.failures))
  const miss = result.results.at(-1)!
  assert.equal(miss.firstFailure, Math.fround(1.91))
  assert.ok(Math.abs(miss.maxErrorMm - 20) < 1e-5)
  await assert.rejects(
    auditGlbMotion(data, { waypoints: [{ ...waypoints[0], time: 3 }] }),
    /exceeds clip/,
  )
})

test('delivered support reproduces a known quadratic acceleration in Z-up millimetres', async () => {
  const bytes = await glb(
    evaluate({
      ...scene,
      parts: {
        base: { ...part, dimensions: [100, 80, 10], position: [0, 0, 5] },
        load: { ...part, position: [0, 0, 100] },
      },
      animation: {
        duration: 1,
        tracks: [
          {
            target: 'parts.load.position',
            keys: [0, 0.5, 1].map((time) => ({ time, value: [20 * time * time, 10, 100] })),
          },
        ],
      },
    }),
    { motion: { fps: 2 }, shot: false },
  )
  const checks = {
    objects: ['base'],
    planeZ: 0,
    loads: [{ object: 'load', kg: 2 }],
    hz: 2,
    inertial: { gravityMmS2: [0, 0, -10000] as [number, number, number] },
  }
  const result = await auditGlbSupport(bytes, checks)
  assert.equal(result.passed, true)
  assert.equal(result.sampleCount, 1)
  const row = result.timeline[0]
  assert.ok(Math.abs(row.loadXY![0] - 4.6) < 1e-4)
  assert.ok(Math.abs(row.loadXY![1] - 10) < 1e-4)
  assert.ok(Math.abs(row.marginMm! - 30) < 1e-4)
  assert.equal(result.sha256, sha256(bytes))
  await assert.rejects(auditGlbSupport(bytes, { ...checks, hz: 600 }), /samples/)
  await assert.rejects(auditGlbSupport(bytes, { ...checks, loads: [{ object: 'load', kg: 0 }] }))
})
test('native and WASM playback agree on a changing support footprint and leg loads', async () => {
  const checks = {
    objects: ['leftSole', 'rightSole'],
    planeZ: 0,
    minContacts: 1,
    minMargin: 2,
    hz: 240,
    loads: [
      { object: 'body', kg: 2 },
      { object: 'head', kg: 1 },
      ...['left', 'right'].flatMap((s) =>
        Object.entries({
          Arm: 0.2,
          Hand: 0.1,
          Thigh: 0.08,
          Knee: 0.02,
          Shin: 0.06,
          Boot: 0.1,
          Sole: 0.04,
        }).map(([part, kg]) => ({ object: s + part, kg })),
      ),
    ],
    inertial: { gravityMmS2: [0, 0, -9810] as [number, number, number], staticFriction: 0.6 },
    summaryOnly: true,
  }
  for (const rig of ['balanced', 'dense']) {
    const bytes = readFileSync(new URL('../benchmarks/sway/' + rig + '.glb', import.meta.url))
    const native = await auditGlbSupport(bytes, checks)
    const web = await auditGlbSupport(bytes, checks, wasm)
    assert.equal(native.passed, rig === 'dense')
    assert.equal(native.sampleCount, 479)
    assert.equal(native.failures, web.failures)
    assert.equal(native.lowestMarginSample, web.lowestMarginSample)
    assert.ok(Math.abs(native.timeline.at(-1)!.marginMm! - web.timeline.at(-1)!.marginMm!) < 1e-6)
  }
})

test('GLB inertia follows a rotating parent and rejects hidden turns', async () => {
  const spin = async (angle: (t: number) => number) =>
    glb(
      evaluate({
        ...scene,
        parts: {
          base: { ...part, dimensions: [120, 120, 10], position: [0, 0, 5] },
          pivot: { ...part, position: [0, 0, 50] },
          wheel: { ...part, position: [0, 0, 0], parent: 'pivot' },
        },
        animation: {
          duration: 1,
          tracks: [
            {
              target: 'parts.pivot.rotation',
              keys: Array.from({ length: 9 }, (_, i) => ({ time: i / 8, value: [0, angle(i / 8), 0] })),
            },
          ],
        },
      }),
      { shot: false, motion: { fps: 8 } },
    )
  const inertiaKgMm2 = [2000, 0, 0, 0, 3000, 0, 0, 0, 4000]
  const checks = {
    objects: ['base'],
    planeZ: 0,
    hz: 2,
    loads: [{ object: 'wheel', kg: 1, inertiaKgMm2 }],
    inertial: { gravityMmS2: [0, 0, -10000] as [number, number, number] },
  }
  const data = await spin((t) => 90 * t * t)
  const turns = await spin((t) => 720 * t)
  for (const module of [undefined, wasm]) {
    const r = await auditGlbSupport(data, checks, module)
    const row = r.timeline[0]
    assert.ok(Math.abs(row.reaction!.spinTorqueNmm![1] - 3 * Math.PI) < 1e-5)
    assert.ok(Math.abs(row.loadXY![0] + 0.3 * Math.PI) < 1e-5)
    await assert.rejects(auditGlbSupport(turns, checks, module), /half-turn/)
    assert.ok((await auditGlbSupport(turns, { ...checks, hz: 8 }, module)).passed)
  }
  await assert.rejects(
    auditGlbSupport(data, {
      ...checks,
      loads: [{ ...checks.loads[0], inertiaKgMm2: [1, 0, 0, 0, 2, 0, 0, 0, 10] }],
    }),
    /tensor/,
  )
})

test('selection refuses a lost parent turn and checks all support observation rates', async () => {
  const frame = evaluate({
    ...scene,
    parts: {
      base: { ...part, dimensions: [120, 120, 10], position: [0, 0, 5] },
      pivot: { ...part, position: [0, 0, 50] },
      wheel: { ...part, position: [0, 0, 0], parent: 'pivot' },
    },
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.pivot.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 720] },
          ],
        },
        {
          target: 'parts.pivot.position',
          keys: [
            { time: 0, value: [0, 0, 50] },
            { time: 1, value: [1, 0, 50] },
          ],
        },
      ],
    },
  })
  const support = {
    objects: ['base'],
    planeZ: 0,
    rates: [8, 16],
    loads: [{ object: 'wheel', kg: 1, inertiaKgMm2: [1, 0, 0, 0, 1, 0, 0, 0, 1] }],
    inertial: { gravityMmS2: [0, 0, -10000] as [number, number, number] },
  }
  const result = await optimizeMotion(frame, { candidates: [2, 8], support })
  assert.ok('error' in result.results[0])
  assert.match(result.results[0].error, /half-turn/)
  assert.ok('observations' in result.results[1])
  assert.equal(result.results[1].observations.length, 2)
  assert.equal(result.selected?.options.motion.fps, 8)
  const failed = await optimizeMotion(frame, { candidates: [8], support: { ...support, rates: [8, 2] } })
  assert.equal(failed.selected, null)
  assert.ok('error' in failed.results[0])
  assert.match(failed.results[0].error, /half-turn/)
})

test('measure a moving vertex over separate windows alongside world waypoints', async () => {
  const data = await glb(evaluate(scene), { motion: { fps: 1 }, shot: false })
  const tip = {
    object: 'a',
    axis: 'y' as const,
    vertex: 0,
    start: 0,
    end: 1,
    minMm: 10,
    maxMm: 10,
  }
  const options = {
    toleranceMm: 0.001,
    waypoints: [{ object: 'rod', time: 0.5, centerMm: [0, 0, 0] as [number, number, number] }],
    excursions: [
      tip,
      { ...tip, end: 0.5, maxMm: 12 },
      { ...tip, start: 0.5, minMm: 0, maxMm: 2 },
      { ...tip, axis: 'z' as const, minMm: 0, maxMm: 0 },
    ],
  }
  const result = await auditGlbMotion(data, options)
  assert.deepEqual(await auditGlbMotion(data, options, wasm), result)
  assert.deepEqual(
    result.results.map((r) => r.failures),
    [0, 0, 1, 1, 0],
  )
  const [, , a, b] = result.results
  assert.ok(Math.abs(a.excursionMm! - 5) < 1e-5)
  assert.ok(Math.abs(b.excursionMm! - (10 - 5)) < 1e-5)
  assert.ok(Math.abs(b.maxErrorMm - (8 - 5)) < 1e-5)
  assert.equal(b.firstFailure, 1)
  for (const invalid of [{ start: 1 }, { end: 1.2 }, { maxMm: 9 }, { vertex: 99999 }]) {
    await assert.rejects(auditGlbMotion(data, { excursions: [{ ...tip, ...invalid }] }))
  }
})

test('multi-material rigid meshes preserve primitive offsets in playback', async () => {
  const bytes = readFileSync(new URL('../benchmarks/encore/blender/result.glb', import.meta.url))
  const options = {
    contacts: [{ object: 'shoe_L', start: 0, end: 2, ground: true }],
    excursions: [
      { object: 'baton', axis: 'z' as const, vertex: 2588, start: 0, end: 1, minMm: 117, maxMm: 119 },
    ],
  }
  const result = await auditGlbMotion(bytes, options)
  assert.deepEqual(await auditGlbMotion(bytes, options, wasm), result)
  assert.ok(result.passed)
  assert.ok(Math.abs(result.results.at(-1)!.excursionMm! - 117.943) < 0.01)
})

test('a camera-aligned segment shrinks between keys even when the loop closes', async () => {
  const bytes = readFileSync(new URL('../benchmarks/encore/agentic3d/result.glb', import.meta.url))
  const projection = {
    object: 'baton',
    vertices: [268, 106] as [number, number],
    minMm: 30,
    view: [0.48, -1.1, 0.313] as [number, number, number],
  }
  const options = {
    loop: ['baton'],
    projections: [projection, { ...projection, view: [-0.72, -1.1, 0.313] as [number, number, number] }],
    toleranceMm: 0.01,
  }
  const result = await auditGlbMotion(bytes, options)
  assert.deepEqual(await auditGlbMotion(bytes, options, wasm), result)
  const [loop, a, b] = result.results
  assert.equal(loop.failures, 0)
  assert.ok(a.failures > 0 && a.minProjectedMm! < 1.2)
  assert.ok(a.worstTime > 0.6 && a.worstTime < 0.65)
  assert.ok(Math.abs(a.maxErrorMm + a.minProjectedMm! - 30) < 1e-8)
  assert.ok(b.minProjectedMm! > 42 && b.failures === 0)
  await assert.rejects(auditGlbMotion(bytes, { projections: [{ ...projection, view: [0, 0, 0] }] }))
})
