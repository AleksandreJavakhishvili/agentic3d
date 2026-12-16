import './isolated.js'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  auditGlbMotion,
  fitExcursion,
  animateChains,
  evaluate,
  openStudio,
  optimizeMotion,
  glb,
} from '../src/sdk.js'
import { rigidWasmFile } from '../src/portable/files.js'
import animation from '../examples/animation.json' with { type: 'json' }
import robot from '../benchmarks/sway/agentic3d/result.json' with { type: 'json' }
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
type P = [number, number, number]
function part(position: P, dimensions: P = [2, 2, 2], parent?: string) {
  return { shape: 'box', material: 'copper', position, dimensions, parent }
}
// A folding actuator on a rotating table. The links use local X and Y.
const actuator = evaluate({
  ...animation,
  parts: {
    table: part([20, -10, 5], [80, 45, 2]),
    pin: part([0, 0, 3], [2, 2, 2], 'table'),
    beam: part([15, 0, 3], [30, 2, 2], 'table'),
    hinge: part([30, 0, 3], [2, 2, 2], 'table'),
    piston: { ...part([40, 0, 3], [2, 20, 2], 'table'), rotation: [0, 0, -90] },
    slide: part([50, 0, 3], [2, 2, 2], 'table'),
  },
  animation: {
    duration: 1,
    tracks: [
      {
        target: 'parts.slide.position',
        interpolation: 'smootherstep',
        keys: [
          { time: 0, value: [50, 0, 3] },
          { time: 1, value: [24, 0, 3] },
        ],
      },
      {
        target: 'parts.table.rotation',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 1, value: [0, 0, 115] },
        ],
      },
    ],
  },
}).scene
const mechanism = {
  parts: ['pin', 'beam', 'hinge', 'piston', 'slide'] as [string, string, string, string, string],
  bend: [0, 0, 1] as P,
}
const input = { chains: [mechanism], fps: 30 }
test('unequal links on a rotating parent agree in Rust native and WASM', async () => {
  const original = structuredClone(actuator)
  const native = await animateChains(actuator, input)
  const web = await animateChains(actuator, input, wasm)
  assert.deepEqual(actuator, original)
  for (const result of [native, web]) {
    assert.equal(result.generatedTracks, 5)
    assert.equal(result.audit.passed, true)
    assert.equal(result.audit.sampleCount, 301)
    const track = result.changes.animation.tracks.find((t) => t.target === 'parts.hinge.position')!
    const final = track.keys.at(-1)!.value as P
    assert.ok(final[2] > 3)
    assert.ok(Math.abs(Math.hypot(final[0], final[1], final[2] - 3) - 30) < 1e-7)
    assert.ok(Math.abs(Math.hypot(final[0] - 24, final[1], final[2] - 3) - 20) < 1e-7)
  }
  assert.equal(native.audit.sha256, web.audit.sha256)
})
test('chain command previews, rejects a coarse bake and commits a passing revision', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: actuator,
    label: 'Table',
  })
  const args = { ...input, base, label: 'Fold' }
  const coarse = await studio.call('animate_chains', { ...args, preview: false, fps: 1 })
  assert.equal(coarse.audit.passed, false)
  assert.equal(coarse.committed, false)
  const support = {
    objects: ['table'],
    loads: [{ object: 'pin', kg: 1 }],
    planeZ: -50,
    hz: 30,
    inertial: { gravityMmS2: [0, 0, -9810] as P },
  }
  const unsupported = await studio.call('animate_chains', { ...args, preview: false, support })
  assert.ok(unsupported.audit.passed)
  assert.equal(unsupported.support?.passed, false)
  assert.equal(unsupported.passed, false)
  assert.equal(unsupported.committed, false)
  const preview = await studio.call('animate_chains', args)
  assert.equal(preview.audit.passed, true)
  assert.equal(preview.committed, false)
  assert.equal((await studio.call('inspect', {})).revision, base)
  const saved = await studio.call('animate_chains', { ...args, preview: false })
  assert.ok(saved.committed)
  const playback = await studio.call('audit_motion', {
    revision: saved.revision,
    motion: { fps: 30 },
    shot: false,
    chains: [mechanism.parts],
  })
  assert.equal(playback.sha256, preview.audit.sha256)
  const delivered = await studio.call('audit_glb_support', {
    revision: saved.revision,
    motion: { fps: 30 },
    shot: false,
    ...support,
  })
  assert.equal(delivered.sha256, playback.sha256)
  assert.equal(delivered.failures, unsupported.support?.failures)
  await assert.rejects(studio.call('animate_chains', { ...args, preview: false }), /conflict/i)
})
test('five targets replace the prior leg solution without changing the head track', async () => {
  const source = evaluate(robot).scene
  const body: P[] = [
    [0, 0, 200],
    [-36, 12, 146],
    [0, 0, 200],
    [24, 12, 170],
    [0, 0, 200],
  ]
  const result = await animateChains(source, {
    tracks: [
      {
        target: 'parts.body.position',
        interpolation: 'smootherstep',
        keys: body.map((value, i) => ({ time: i / 2, value })),
      },
    ],
    chains: ['left', 'right'].map((side) => ({
      parts: [side + 'Hip', side + 'Thigh', side + 'Knee', side + 'Shin', side + 'Ankle'],
      bend: [0, -1, 0],
    })),
    planted: ['leftSole', 'rightSole'],
    loop: Object.keys(source.parts!),
  })
  assert.ok(result.audit.passed)
  assert.equal(result.generatedTracks, 10)
  assert.equal(result.changes.animation.tracks.length, 12)
  const head = (a: typeof source.animation) => a!.tracks.find((t) => t.target === 'parts.head.rotation')
  assert.deepEqual(head(result.changes.animation), head(source.animation))
})
test('rejects unreachable, ambiguous and cyclic inputs', async () => {
  const move = (x: number) => ({
    target: 'parts.slide.position',
    keys: [{ time: 0, value: [x, 0, 3] as P }],
  })
  await assert.rejects(
    animateChains(actuator, { ...input, tracks: [move(51)] }),
    /hinge at 0 s: Target outside/,
  )
  await assert.rejects(
    animateChains(actuator, { chains: [{ ...mechanism, bend: [1, 0, 0] }], tracks: [move(40)] }),
    /Ambiguous bend/,
  )
  await assert.rejects(
    animateChains(actuator, { chains: [mechanism, mechanism] }),
    /Shared chain output/,
  )
  const invalid = structuredClone(actuator)
  invalid.parts!.slide.parent = 'hinge'
  await assert.rejects(animateChains(invalid, input), /Driven chain ancestor/)
})

test('motion optimizer ranks by bytes, reproduces a selected export and preserves revision', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const fit = await animateChains(actuator, input)
  const scene = { ...actuator, ...fit.changes }
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Optimize',
    scene,
  })
  const settings = { candidates: [30, 1, 20], geometry: { chains: [mechanism.parts] } }
  const r = await studio.call('optimize_motion', { revision, ...settings })
  assert.ok(r.passed && r.selected)
  assert.equal(r.selected.options.motion.fps, 20)
  assert.equal(r.results[1].passed, false)
  const frame = evaluate(scene)
  const bytes = await glb(frame, r.selected.options)
  const { sha256 } = await import('../src/digest.js')
  assert.equal(sha256(bytes), r.selected.sha256)
  assert.equal(bytes.length, r.selected.bytes)
  const failure = await optimizeMotion(frame, { ...settings, candidates: [1] })
  assert.equal(failure.selected, null)
  assert.equal(failure.passed, false)
  await assert.rejects(optimizeMotion(frame, { candidates: [2] }), /geometry or support/)
  await assert.rejects(optimizeMotion(frame, { ...settings, candidates: [1, 1] }), /distinct/)
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test('scale a body gesture and solve only the interior of both planted chains', async () => {
  const source = evaluate(robot).scene
  const input: Parameters<typeof fitExcursion>[1] = {
    object: 'body',
    controls: ['parts.body.position'],
    reference: { start: 0, end: 1 },
    window: { start: 1, end: 2 },
    motion: { fps: 24 },
    fade: 0,
    ratio: 0.7,
    tolerance: 0.0001,
    solve: ['left', 'right'].map((side) => ({
      parts: [side + 'Hip', side + 'Thigh', side + 'Knee', side + 'Shin', side + 'Ankle'],
      bend: [0, -1, 0],
    })),
    geometry: { planted: ['leftSole', 'rightSole'], loop: Object.keys(source.parts!), toleranceMm: 0.5 },
  }
  const native = await fitExcursion(source, input)
  assert(native.passed && native.changes)
  assert.equal(native.sha256, (await fitExcursion(source, input, wasm)).sha256)
  const guarded = await fitExcursion(source, {
    ...input,
    maxAttempts: 2,
    support: {
      objects: ['leftSole', 'rightSole'],
      planeZ: 0,
      loads: [
        { object: 'body', kg: 2 },
        { object: 'head', kg: 1 },
      ],
      rates: [24, 240],
      minMargin: 2,
      inertial: { gravityMmS2: [0, 0, -9810], staticFriction: 0.6 },
    },
  })
  assert.deepEqual(
    guarded.trials[1].observations?.map((r) => r.passed),
    [true, false],
  )
  assert.equal(guarded.trials[1].reason, 'support')
  assert.equal(guarded.changes, null)
  const old = source.animation!.tracks
  for (const [i, track] of native.changes.animation.tracks.entries()) {
    assert.equal(track.target, old[i].target)
    assert.deepEqual(track.keys.slice(0, 25), old[i].keys.slice(0, 25))
    assert.deepEqual(track.keys.at(-1), old[i].keys.at(-1))
    if (track.target === 'parts.head.rotation') assert.deepEqual(track, old[i])
    else assert.notDeepEqual(track.keys[36], old[i].keys[36])
  }
  const noSolve = await fitExcursion(source, {
    ...input,
    solve: undefined,
    maxAttempts: 2,
    geometry: { chains: input.solve!.map((s) => s.parts), toleranceMm: 0.5 },
  })
  assert.equal(noSolve.trials[1].reason, 'geometry')
  assert.equal(noSolve.changes, null)
  const unreachable = await fitExcursion(source, { ...input, ratio: 4, maxAttempts: 2 })
  assert.equal(unreachable.changes, null)
  assert.match(unreachable.trials[1].reason!, /outside reachable/)
  await assert.rejects(
    fitExcursion(source, { ...input, controls: [...input.controls, 'parts.leftKnee.position'] }),
    /driven by a chain/,
  )
})

test('one revision solves at authored knots, resamples only edited tracks and checks the delivered bytes', async (t) => {
  const scene = evaluate(robot).scene
  const args: Parameters<typeof fitExcursion>[1] = {
    object: 'body',
    controls: ['parts.body.position'],
    reference: { start: 0, end: 1 },
    window: { start: 1, end: 2 },
    ratio: 0.65,
    fade: 0,
    smooth: true,
    motion: { fps: 96 },
    maxAttempts: 2,
    solve: ['left', 'right'].map((side) => ({
      parts: [side + 'Hip', side + 'Thigh', side + 'Knee', side + 'Shin', side + 'Ankle'],
      bend: [0, -1, 0],
    })),
    geometry: { planted: ['leftSole', 'rightSole'], loop: Object.keys(scene.parts!), toleranceMm: 0.5 },
    support: {
      objects: ['leftSole', 'rightSole'],
      planeZ: 0,
      loads: [
        { object: 'body', kg: 2 },
        { object: 'head', kg: 1 },
      ],
      rates: [24, 240],
      minMargin: 2,
      inertial: { gravityMmS2: [0, 0, -9810], staticFriction: 0.6 },
    },
  }
  const result = await fitExcursion(scene, args)
  assert(result.changes && result.passed)
  assert.equal(result.sha256, (await fitExcursion(scene, args, wasm)).sha256)
  const last = result.trials.at(-1)!
  assert.equal(last.ratio, last.travelMm! / result.referenceMm)
  assert.equal(last.observations?.length, 2)
  for (const [i, track] of result.changes.animation.tracks.entries()) {
    const old = scene.animation!.tracks[i]
    if (track.target === 'parts.head.rotation') assert.deepEqual(track, old)
    else {
      assert.equal(track.keys.length, 193)
      assert.deepEqual(
        track.keys.filter((k, j) => j % 4 === 0 && k.time <= 1),
        old.keys.slice(0, 25),
      )
    }
  }
  await assert.rejects(fitExcursion(scene, { ...args, motion: { fps: 60 } }), /higher integer multiple/)
  await assert.rejects(
    fitExcursion(scene, { ...args, motion: { fps: 96, interpolation: 'STEP' } }),
    /LINEAR/,
  )
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene,
    label: 'Robot',
  })
  const edit = { ...args, base, label: 'Soften', preview: false }
  const failed = await studio.call('fit_excursion', { ...edit, motion: { fps: 72 } })
  assert(!failed.committed && !failed.passed)
  assert.equal(failed.trials.at(-1)?.reason, 'support')
  const saved = await studio.call('fit_excursion', edit)
  assert(saved.committed)
  const check = await studio.call('audit_motion', {
    revision: saved.revision,
    ...args.geometry,
    ...saved.options,
  })
  assert.equal(check.sha256, result.sha256)
})

test('a rotating unequal-link mechanism can be connected yet folded the wrong way', async () => {
  const joints: [string, string, string] = ['pin', 'hinge', 'slide']
  const up = { joints, direction: [0, 0, 1] as P }
  const down = { joints, direction: [0, 0, -1] as P }
  const fit = await animateChains(actuator, { ...input, bends: [up] })
  assert(fit.passed)
  const bytes = await glb(evaluate({ ...actuator, ...fit.changes }), {
    shot: false,
    motion: { fps: 30 },
  })
  const checks = {
    chains: [mechanism.parts],
    bends: [up, down],
    projections: [
      { object: 'beam', vertices: [0, 1] as [number, number], view: [0, 0, 1] as P, minMm: 0 },
    ],
    excursions: [
      {
        object: 'hinge',
        vertex: 'center' as const,
        axis: 'z' as const,
        start: 0,
        end: 1,
        minMm: 1,
        maxMm: 30,
      },
    ],
    waypoints: [{ object: 'hinge', time: 0, centerMm: [50, -10, 8] as P }],
  }
  const audit = await auditGlbMotion(bytes, checks)
  assert.deepEqual(await auditGlbMotion(bytes, checks, wasm), audit)
  const bends = audit.results.filter((r) => r.kind === 'bend')
  assert.equal(bends.length, 2)
  assert(Math.abs(bends[0].minBendMm!) < 0.001)
  assert(bends[1].minBendMm! < -19)
  assert.equal(bends[1].worstTime, 1)
  assert.deepEqual(
    audit.results.filter((r) => r.failures),
    [bends[1]],
  )
  const failed = await animateChains(actuator, { ...input, bends: [down] })
  assert.equal(failed.passed, false)
  await assert.rejects(auditGlbMotion(bytes, { bends: [{ joints, direction: [0, 0, 0] }] }), /nonzero/)
})
