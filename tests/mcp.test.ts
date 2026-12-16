import measured from '../benchmarks/restitution/measured.json' with { type: 'json' }
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import calibration from '../examples/impact-calibration.json' with { type: 'json' }
import { commands } from '../src/commands.js'

async function connect(t: TestContext, ...flags: string[]) {
  const home = mkdtempSync(join(tmpdir(), 'ex-mcp-'))
  const client = new Client({ name: 'integration-test', version: '1' })
  t.after(async () => {
    await client.close()
    rmSync(home, { recursive: true })
  })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/mcp.ts', ...flags],
      env: { AGENTIC3D_HOME: home, PATH: process.env.PATH ?? '' },
    }),
  )
  return client
}

test('compact discovery scopes available tools and retains validation and revision checks', async (t) => {
  const client = await connect(t, '--compact', '--tools', 'edit,inspect')
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((o) => o.name).sort(), ['describe_input', 'edit', 'inspect'])
  const edit = tools.find((o) => o.name === 'edit')!
  assert.ok(JSON.stringify(edit.inputSchema).length < 1000)
  assert.ok(edit.inputSchema.required?.includes('changes'))
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args })
  const lookup = await call('describe_input', { command: 'edit', path: 'changes.materials.*' })
  const decoded = JSON.parse((lookup.content as { text: string }[])[0].text)
  assert.equal(decoded.input.properties.roughness.maximum, 1)
  assert.equal((await call('describe_input', { command: 'restore' })).isError, true)
  assert.equal((await call('restore', { revision: 1, base: 1, label: 'bad' })).isError, true)
  const change = { base: 1, label: 'blue', changes: { materials: { stone: { color: '#bce4ff' } } } }
  assert.equal(
    (await call('edit', { ...change, changes: { materials: { stone: { roughness: 8 } } } })).isError,
    true,
  )
  const accepted = await call('edit', change)
  assert.ok(!accepted.isError, JSON.stringify(accepted.content))
  const saved = JSON.parse((accepted.content as { text: string }[])[0].text)
  assert.equal(saved.scene.materials.stone.color, '#bce4ff')
  assert.equal(saved.revision, 2)
  const projected = await call('edit', {
    ...change,
    base: 2,
    changes: { exposure: 0 },
    select: ['/exposure'],
  })
  assert.deepEqual(JSON.parse((projected.content as { text: string }[])[0].text), {
    revision: 3,
    fields: { '/exposure': { value: 0 } },
  })
  assert.equal((await call('edit', change)).isError, true)
})

test('MCP stdio tool discovery, edit, conflict and restore', async (t) => {
  const client = await connect(t)
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), Object.keys(commands).sort())
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args })
  const ok = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await call(name, args)
    assert.ok(!reply.isError, JSON.stringify(reply.content))
    return JSON.parse((reply.content as { text: string }[])[0].text)
  }
  assert.match((await ok('authoring_guide')).guide, /compose\(/)
  assert.match((await ok('authoring_guide', { topic: 'motion' })).guide, /auditGlbVisibility/)
  const rebound = await ok('calibrate_restitution', measured)
  assert.ok(rebound.linear.holdout.rmsCoefficientError < rebound.constant.holdout.rmsCoefficientError)
  const fitted = await ok('calibrate_impact', calibration)
  assert.equal(fitted.status, 'validated')
  assert.equal(fitted.friction, 0.25)
  assert.equal(fitted.holdout.maxErrorMmS, 0)
  const initial = await ok('inspect')
  assert.equal(initial.revision, 1)
  const gap = await ok('surface_gap', { first: 'face-0', second: 'face-1' })
  assert.ok(gap.distance > 0.06 && gap.distance < 0.07)
  assert.equal(gap.units, 'mm')
  const support = await ok('support', { objects: ['face-0'], planeZ: -100 })
  assert.equal(support.parts[0].state, 'floating')
  const balance = await ok('audit_support', {
    objects: ['face-0'],
    planeZ: -100,
    loads: [{ object: 'face-0', kg: 1 }],
    equilibrium: { effectiveGravityMmS2: [1000, 0, -10000] },
  })
  assert.equal(balance.equilibrium.requiredFriction, 0.1)
  assert.equal(balance.timeline[0].edgeMomentNmm, null)
  assert.equal(balance.firstFailure, 0)
  assert.equal(balance.timeline[0].marginMm, null)
  const audit = await ok('audit_gaps', {
    times: [0, 1],
    maxStep: 0.5,
    pairs: [{ first: 'face-0', second: 'face-1', min: 0.06, max: 0.07 }],
  })
  assert.equal(audit.passed, true)
  assert.deepEqual(audit.samples, [0, 0.5, 1])
  const asset = await ok('compile_glb', { source: JSON.stringify(initial.scene) })
  const bytes = readFileSync(asset.asset)
  assert.equal(bytes.length, asset.bytes)
  const source = readFileSync('examples/animation.json', 'utf8')
  const clip = await ok('compile_glb', {
    source,
    motion: { fps: 10, duration: 0.35, interpolation: 'STEP' },
  })
  assert.deepEqual(clip.motion.staticTracks, ['camera.span', 'lights.key.power'])
  const binary = readFileSync(clip.asset)
  const doc = JSON.parse(binary.toString('utf8', 20, 20 + binary.readUInt32LE(12)))
  const sampler = doc.animations[0].samplers[0]
  assert.equal(sampler.interpolation, 'STEP')
  assert.equal(doc.accessors[sampler.input].count, 5)
  assert.equal(doc.accessors[sampler.input].max[0], Math.fround(0.35))
  const dense = await ok('compile_glb', { source, motion: { fps: 240, duration: 0.5 } })
  assert.equal(dense.motion.fps, 240)
  assert.equal((await call('compile_glb', { source, motion: { fps: 241 } })).isError, true)
  const imported = await ok('import_shot', { glb: bytes.toString('base64') })
  assert.deepEqual(imported.shot.lights, initial.scene.lights)
  assert.equal((await ok('inspect')).revision, 1)
  const change = {
    base: 1,
    label: 'Ice',
    changes: { materials: { stone: { color: '#bce4ff' } }, lights: { key: { power: 1800 } } },
  }
  assert.equal((await ok('edit', change)).revision, 2)
  assert.equal((await call('edit', change)).isError, true)
  if (process.env.TEST_RENDER) {
    const result = await call('render', {
      width: 160,
      height: 120,
      samples: 2,
      changes: { exposure: 0.5 },
    })
    const shots = await ok('renders', { includeScene: true })
    assert.equal(shots[0].scene.exposure, 0.5)
    assert.equal((await ok('inspect')).scene.exposure, initial.scene.exposure)
    assert.ok(!result.isError, JSON.stringify(result.content))
    assert.equal((result.content as { type: string }[])[1].type, 'image')
  }
  assert.deepEqual(
    (await ok('restore', { revision: 1, base: 2, label: 'Restore' })).scene,
    initial.scene,
  )
  assert.equal((await ok('history')).length, 3)
  const panelGeometry = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2],
    normals: [0, 0, -1, 0, 0, -1, 0, 0, -1],
  }
  const panelAssets = { panel: panelGeometry }
  const plan = await ok('audit_meshes', {
    changes: { assets: panelAssets },
    asset: 'panel',
    planRepairs: true,
  })
  assert.deepEqual(plan.normalPlan.changes, { recomputeNormals: { panel: 120 } })
  const changes = { ...plan.normalPlan.changes, assets: panelAssets }
  const check = await ok('audit_meshes', { changes, asset: 'panel' })
  assert.equal(check.meshes[0].normals.opposingCorners, 0)
  const smooth = await ok('audit_meshes', {
    changes: { assets: panelAssets, subdivision: { panel: { levels: 2 } } },
    asset: 'panel',
    evaluated: true,
  })
  assert.equal(smooth.meshes[0].triangles, 16)
  const saved = await ok('edit', { base: check.revision, changes, label: 'Import corrected panel' })
  assert.deepEqual(saved.scene.assets.panel.normals, [0, 0, 1, 0, 0, 1, 0, 0, 1])
  assert.equal((await ok('history')).length, 4)
  const comparison = await ok('diff', { base: 3, revision: 4 })
  assert.equal(comparison.changes[0].path, '/assets')
  const review = await ok('review_edit', { base: 3, changes: { exposure: 0 } })
  assert.equal(review.revision, 4)
  assert.equal(review.canApply, true)
  assert.equal((await ok('history')).length, 4)

  const orchard = await ok('replace', {
    base: 4,
    label: 'debug',
    scene: JSON.parse(readFileSync('examples/orchard.json', 'utf8')),
  })
  const refined = await ok('refine_physics', {
    revision: orchard.revision,
    steps: 3,
    impulses: [{ step: 1, target: 'moon', vector: [0, 0, 100], at: { local: [1, 0, 0] } }],
  })
  assert.equal(refined.revision, orchard.revision)
  assert.equal(refined.comparisons.length, 3)
  assert.ok(refined.comparisons[0].peaks.orientationRad.delta >= 0)
  const spin = await ok('simulate', {
    revision: orchard.revision,
    steps: 20,
    capture: true,
    stride: 20,
    stop: { kind: 'physics', entity: 'moon', metric: 'spinRadS', atLeast: 0.001 },
    impulses: [{ step: 1, target: 'moon', vector: [0, 0, 100], at: { local: [1, 0, 0] } }],
  })
  assert.equal(spin.breakpoint.tick, 1)
  const spinning = await ok('sample', spin.capture)
  assert.deepEqual(spinning.parts.moon.position, spin.frames[1].transforms.moon.slice(12, 15))
  assert.equal(spin.peaks.moon.spinRadS.tick, 1)
  assert.ok(spin.frames[1].motion.moon.spinRadS[1] < 0)
  const trace = await ok('trace_game', {
    revision: orchard.revision,
    inputs: [{ x: 0, y: 1, ticks: 190 }],
    watch: ['door'],
    capture: true,
    observe: ['moon'],
    stop: { kind: 'rule', index: 2 },
  })
  assert.ok(trace.peaks.moon.speedMmS.value > 0)
  assert.ok(trace.samples.at(-1).motion.moon.enabled)
  assert.equal(trace.breakpoint.decision, 'fired')
  assert.equal(trace.samples.at(-1).objects.door.visible, false)
  assert.equal(trace.capture.replay.tick, trace.breakpoint.tick)
  const still = await ok('sample', trace.capture)
  assert.equal(still.parts.door, undefined)
  assert.ok(still.parts.moon)
  assert.equal(still.game, undefined)
  if (process.env.TEST_CHROME) {
    const observed = await call('observe_game', {
      revision: orchard.revision,
      width: 400,
      height: 300,
      watch: ['door', 'moon'],
      replay: { inputs: [{ x: 0, y: 1, ticks: 190 }], tick: trace.breakpoint.tick },
    })
    assert.ok(!observed.isError, JSON.stringify(observed.content))
    const [info, image] = observed.content as { type: string; text: string; data: string }[]
    const report = JSON.parse(info.text)
    const scan = await ok('audit_game', {
      revision: orchard.revision,
      width: 320,
      height: 240,
      watch: ['door'],
      replay: { inputs: [{ x: 0, y: 1, ticks: 190 }] },
      start: trace.breakpoint.tick - 1,
      end: trace.breakpoint.tick + 1,
      stride: 1,
      minFraction: 0,
    })
    assert.equal(scan.audit.samples, 3)
    assert.equal(scan.audit.objects.door.states.hidden, 2)
    assert.equal(scan.audit.firstFailure.tick, trace.breakpoint.tick)
    assert.equal(report.observations.door.state, 'hidden')
    assert.ok(report.observations.moon.visiblePixels > 0)
    assert.equal(image.type, 'image')
    assert.deepEqual(Buffer.from(image.data, 'base64'), readFileSync(report.png))
  }
  assert.equal((await ok('inspect')).revision, orchard.revision)
  const prism = await ok('replace', {
    base: orchard.revision,
    label: 'collision layers',
    scene: JSON.parse(readFileSync('examples/prism-lock.json', 'utf8')),
  })
  const layerChange = await ok('trace_game', {
    revision: prism.revision,
    rays: [{ from: 'pearl', direction: [1, 0, 0], maxDistance: 150 }],
    ...JSON.parse(readFileSync('examples/replays/prism-lock.json', 'utf8')),
    stop: { kind: 'event', type: 'collisions', entity: 'pearl' },
  })
  assert.equal(layerChange.breakpoint.tick, 121)
  assert.equal(layerChange.samples[0].hits[0].body, 'coral_field')
  assert.equal(layerChange.samples.at(-1).hits[0].body, 'foam_field')
  assert.deepEqual(layerChange.samples.at(-1).objects.pearl.collidesWith, ['default', 'foam'])
  const castChange = await ok('trace_game', {
    revision: prism.revision,
    casts: [{ from: 'pearl', direction: [1, 0, 0], maxDistance: 200, exclude: ['deck'], verify: true }],
    ...JSON.parse(readFileSync('examples/replays/prism-lock.json', 'utf8')),
    stride: 500,
    stop: { kind: 'cast', phase: 'change', index: 0 },
  })
  assert.equal(castChange.breakpoint.tick, layerChange.breakpoint.tick)
  assert.equal(castChange.breakpoint.previous.body, 'coral_field')
  assert.equal(castChange.breakpoint.current.body, 'foam_field')
  assert.deepEqual(
    castChange.samples.map((s: { tick: number }) => s.tick),
    [0, 121],
  )
  assert.equal(castChange.samples.at(-1).castHits[0].body, 'foam_field')
  const garden = await ok('replace', {
    base: prism.revision,
    label: 'navigation',
    scene: JSON.parse(readFileSync('examples/tide-gardens.json', 'utf8')),
  })
  const route = await ok('navigate_game', {
    revision: garden.revision,
    floor: 'deck',
    target: [76, 0],
    margin: 1.5,
  })
  assert.equal(route.status, 'won')
  assert.equal((await ok('play', { revision: garden.revision, ...route.replay })).ticks, route.ticks)
  const crossing = await ok('replace', {
    base: garden.revision,
    label: 'moving gates',
    scene: JSON.parse(readFileSync('examples/crossing.json', 'utf8')),
  })
  const timed = await ok('navigate_game', {
    revision: crossing.revision,
    floor: 'deck',
    target: [50, 0],
    timing: {},
  })
  assert.equal(timed.timing.verified, true)
  assert.equal((await ok('play', { revision: crossing.revision, ...timed.replay })).status, 'won')
  const detour = await ok('navigate_game', {
    revision: crossing.revision,
    floor: 'deck',
    target: [50, 0],
    timing: { reroute: true },
  })
  assert.equal(detour.timing.verified, true)
  assert.equal(detour.timing.detours[0].reason, 'disconnected')
  if (process.env.TEST_RENDER) {
    const meter = await ok('optimize_lighting', {
      revision: 1,
      strategy: 'exposure',
      verify: { width: 200, height: 160, samples: 8 },
      objects: ['face-0', 'face-1', 'face-2', 'face-3', 'face-4', 'face-5'],
      width: 160,
      height: 128,
      samples: 4,
      backend: 'cpu',
    })
    assert.equal(meter.nativeTraces, 2)
    assert.equal(meter.verification.nativeTraces, 1)
    assert.equal(meter.verification.candidates[0].previewIndex, 0)
    assert.ok(meter.metrics.pixels > 0)
    assert.equal((await ok('inspect')).revision, crossing.revision)
  }
  const dial = await ok('replace', {
    base: crossing.revision,
    label: 'Tilt timing',
    scene: JSON.parse(readFileSync('examples/tide-dial.json', 'utf8')),
  })
  const timing = await ok('time_action', {
    revision: dial.revision,
    changes: JSON.parse(readFileSync('examples/patches/tide-dial-tilt.json', 'utf8')),
    ...JSON.parse(readFileSync('examples/replays/tide-dial.json', 'utf8')),
    from: 88,
    through: 94,
  })
  assert.equal(timing.selected, 91)
  const { revision: pin, changes: patch, replay: winning } = timing
  assert.equal((await ok('play', { revision: pin, changes: patch, ...winning })).ticks, 126)
  assert.equal((await ok('play', { revision: pin, ...winning })).ticks, 123)
  const compared = await ok('compare_game', {
    revision: pin,
    changes: patch,
    ...winning,
    actionRange: { from: 90, through: 92 },
    maxSignalShift: 0,
    against: { backend: 'rapier' },
  })
  assert.equal(compared.actionComparison.tested, 3)
  assert.ok(compared.signalComparison.originalCount > 0)
  assert.equal(compared.against.ticks, 126)
  assert.equal(compared.original.backend, 'native')
  assert.equal((await ok('inspect')).revision, dial.revision)
})

test('compact MCP reviews impacts and verifies game joints using only workspace handles and digests', async (t) => {
  const client = await connect(
    t,
    '--compact',
    '--tools',
    'replace,mass_properties,simulate,review_impact,trace_game,review_joints,verify_joints,tune_slider,tune_hinge',
  )
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args })
    assert.ok(!result.isError, JSON.stringify(result.content))
    return JSON.parse((result.content as { text: string }[])[0].text)
  }
  await call('replace', {
    base: 1,
    label: 'Contact',
    scene: JSON.parse(readFileSync('examples/glancing.json', 'utf8')),
  })
  const { bodies } = await call('mass_properties', { bodies: ['left'] })
  assert.deepEqual(bodies.left.centerWorldMm, [-0.15, 1.999, 0])
  assert.ok(Math.abs(bodies.left.inertiaKgMm2[0] - 0.4) < 1e-9)
  const { breakpoint } = await call('simulate', {
    steps: 4,
    stride: 4,
    stop: { kind: 'solver', metric: 'narrowPhaseTests', atLeast: 1 },
  })
  assert.equal(breakpoint.tick, 1)
  assert.equal(breakpoint.previous, 0)
  assert.ok(breakpoint.value >= 1)
  const { certificate } = await call('simulate', { steps: 1, certificate: { tick: 1 } })
  const reviewed = await call('review_impact', {
    packetId: certificate.packetId,
    sha256: certificate.sha256,
    check: false,
    formulas: [{ name: 'approach', expression: 'before.n < 0' }],
  })
  assert.equal(reviewed.review.mode, 'append')
  assert.deepEqual(reviewed.certificate.formulaViolations, [])
  assert.equal(JSON.parse(readFileSync(reviewed.certificate.observations, 'utf8')).version, 15)

  const scene = JSON.parse(readFileSync('examples/dial-catch.json', 'utf8'))
  scene.physics.backend = 'native'
  await call('replace', { base: 2, label: 'Game', scene })
  const {
    freeHinge,
    jointCertificate: { packetId, sha256 },
  } = await call('trace_game', {
    ...JSON.parse(readFileSync('examples/replays/dial-catch.json', 'utf8')),
    stride: 250,
    freeHinge: { joint: 'sweep', at: 1, direction: 'rising' },
    jointCertificate: { tick: 162, throughTick: 163 },
  })
  assert.equal(freeHinge.expectedTick, 111)
  assert.equal(freeHinge.samples, 170)
  const brake = await call(
    'simulate',
    JSON.parse(readFileSync('examples/requests/hinge-brake.json', 'utf8')),
  )
  assert.equal(brake.freeHinge.numericalTicks, 0)
  assert.equal(brake.freeHinge.impulseTicks, 1)
  assert.equal(brake.freeHinge.expectedTick, 105)
  assert.equal(brake.freeHinge.actualTick, 106)
  const { certificate: candidate } = await call('review_joints', {
    packetId,
    sha256,
    poseLimits: { maxLinearMm: 0.01, maxAngularRad: 0.001 },
    motionLimits: {
      maxLinearMmS: 1000,
      maxAngularRadS: 100,
      correction: { maxLinearMm: 0.01, maxAngularRad: 0.001 },
    },
    check: false,
  })
  assert.equal(candidate.sceneReplayed, false)
  assert.equal(candidate.version, 15)
  assert.equal(candidate.firstMotionSolve, 0)
  assert.ok(candidate.motionChecks > 0)
  assert.ok(candidate.correctionChecks > 0)
  assert.equal(candidate.correctionChecks, candidate.driftChecks)
  assert.ok(Number.isFinite(candidate.peakCorrectionRad.value))
  assert.notEqual(candidate.sha256, sha256)
  const verified = await call('verify_joints', {
    packetId: candidate.packetId,
    sha256: candidate.sha256,
    leanSha256: candidate.leanSha256,
    check: false,
  })
  assert.equal(verified.sceneReplayed, true)
  assert.equal(verified.status, 'unchecked')
  assert.equal(verified.solves, 8)
  await call('replace', {
    base: 3,
    label: 'Slider',
    scene: JSON.parse(readFileSync('examples/return-trip.json', 'utf8')),
  })
  const drive = await call('trace_game', {
    inputs: [{ x: 0, y: 0, ticks: 210 }],
    stride: 210,
    changes: { solver: { predictTravel: { shuttle: 'exponential' } } },
    freeSlider: { joint: 'shuttle', at: 54, direction: 'rising' },
  })
  assert.equal(drive.freeSlider.expectedTick, 205)
  assert.equal(drive.freeSlider.actualTick, 205)
  const release = await call(
    'simulate',
    JSON.parse(readFileSync('examples/requests/slider-release.json', 'utf8')),
  )
  assert.equal(release.freeSlider.loadChanges, 2)
  assert.equal(release.freeSlider.impulseTicks, 1)
  assert.equal(release.freeSlider.actualTick, 63)
  assert.ok(release.freeSlider.peakTravelMm.absoluteError < 1e-9)
  const tuned = await call(
    'tune_slider',
    JSON.parse(readFileSync('examples/requests/tune-slider.json', 'utf8')),
  )
  assert.equal(tuned.edit.changes.solver.predictTravel.shuttle, 'exponential')
  await call('replace', {
    base: 4,
    label: 'Rotor',
    scene: JSON.parse(readFileSync('examples/weighted-rotor.json', 'utf8')),
  })
  const hinge = await call(
    'tune_hinge',
    JSON.parse(readFileSync('examples/requests/tune-hinge.json', 'utf8')),
  )
  assert.deepEqual(hinge.edit.changes.solver, { predictTravel: { spindle: 'exponential' } })
  const massesKg = { east: 5, west: 5 }
  const heavy = await call('tune_hinge', {
    freeHinge: { joint: 'spindle', direction: 'rising', at: 1, attachments: 'fixed' },
    cases: [{ steps: 5, massesKg }],
    alternatives: [{ predictTravel: { spindle: 'exponential' } }],
  })
  assert.deepEqual(heavy.trials[0].cases[0].massesKg, massesKg)
  assert.equal(heavy.trials[0].cases[0].inertiaKgMm2, 1614.5)
  const sweep = await call(
    'tune_hinge',
    JSON.parse(readFileSync('examples/requests/rotor-sweep.json', 'utf8')),
  )
  assert.equal(sweep.edit, null)
  const measured = sweep.trials[1].cases[0]
  assert.equal(measured.motionSweep.peaks.speedErrorRadS.start, 40)
  assert.deepEqual(measured.actionComparison.firstMismatch.failures, ['speed'])
})

test('compact MCP reads and edits one region of a shared terrain shape', async (t) => {
  const client = await connect(t, '--compact', '--tools', 'height_region,edit,replace')
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = await client.callTool({ name, arguments: args })
    assert.ok(!reply.isError, JSON.stringify(reply.content))
    return JSON.parse((reply.content as { text: string }[])[0].text)
  }
  const scene = JSON.parse(readFileSync('examples/terrain.json', 'utf8'))
  const { revision: base } = await call('replace', { base: 1, scene, label: 'tile', select: [] })
  const changes = { heightEdits: { basin: [{ x: 1, y: 2, values: [[0.45, 0.55]] }] } }
  const saved = await call('edit', { base, label: 'rim', changes, select: [] })
  assert.deepEqual(saved, { revision: 3, fields: {} })
  const region = await call('height_region', { name: 'basin', x: 1, y: 2, width: 2, height: 1 })
  assert.deepEqual(region.values, [[0.45, 0.55]])
})

test('compact MCP can select a solver using an analytical rebound request', async (t) => {
  const client = await connect(t, '--compact', '--tools', 'replace,tune_ballistic')
  const scene = JSON.parse(readFileSync('examples/rebound.json', 'utf8'))
  delete scene.physics.contactTiming
  const saved = await client.callTool({
    name: 'replace',
    arguments: { base: 1, label: 'Rebound', scene },
  })
  assert.ok(!saved.isError, JSON.stringify(saved.content))
  const report = await client.callTool({
    name: 'tune_ballistic',
    arguments: JSON.parse(readFileSync('examples/requests/tune-ballistic.json', 'utf8')),
  })
  assert.ok(!report.isError, JSON.stringify(report.content))
  const data = JSON.parse((report.content as { text: string }[])[0].text)
  assert.equal(data.edit.base, 2)
  assert.equal(data.edit.changes.solver.contactTiming, 'entry')
  assert.equal(data.trials[data.selected].checks[0].count, 241)
})
