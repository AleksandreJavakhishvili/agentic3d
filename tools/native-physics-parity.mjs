import { extrusionCatch, meshCatch } from '../verification/mesh-catch.mjs'
import { tiltingPlatform, landingHeight } from '../verification/tilting-platform.mjs'
import { turningBridge } from '../verification/turning-bridge.mjs'
import { diagonalLift } from '../verification/diagonal-lift.mjs'
// Run the standalone binary with no PATH. The comparison process uses the
// full SDK and its addon, with identical authored time steps and materials.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freezeGame } from '../src/game/capture.ts'
import { timeAction } from '../src/game/time-action.ts'
import { traceGame } from '../src/game/trace.ts'
import { createSession, runInputs } from '../src/game/session.ts'
import { evaluate } from '../src/scene.ts'
import { intervalLayout } from '../src/physics/world.ts'
import { openPhysics } from '../src/physics.ts'
import { fixedBatch, nativeRigid, variableBatch } from '../src/physics/rigid-runtime.ts'
import { rigidWasmFile } from '../src/portable/files.ts'
import { bentScenes } from '../verification/bent.ts'
import { loadGlb } from './load-verified-glb.mjs'
import { AnimationMixer, LoopOnce, Euler, Quaternion, Vector3 } from 'three'

const home = mkdtempSync(join(tmpdir(), 'native-physics-'))
const bin = 'native-agent/target/release/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
function run(tool, args) {
  return JSON.parse(
    execFileSync(bin, [tool, '-'], {
      input: JSON.stringify(args),
      env: { ...process.env, AGENTIC3D_HOME: home, PATH: '' },
      maxBuffer: 16 * 1024 * 1024,
    }),
  )
}
let base = 1,
  ticks = 0,
  peak = 0
function compare(actual, expected, label, tolerance = 1e-8) {
  assert.equal(actual.length, expected.length)
  for (let i = 0; i < actual.length; i++) {
    const error = Math.abs(actual[i] - expected[i])
    peak = Math.max(peak, error)
    assert.ok(error < tolerance, label + ' ' + i + ' ' + actual[i] + ' vs ' + expected[i])
  }
}
function compareImpact(actual, expected) {
  const exact = { ...actual }
  for (const key of [
    'normal',
    'pointMm',
    'impulseKgMmS',
    'closingMmS',
    'normalImpulseKgMmS',
    'fraction',
    'seconds',
  ]) {
    compare([actual[key]].flat(), [expected[key]].flat(), key)
    exact[key] = expected[key]
  }
  assert.deepEqual(exact, expected)
}
async function checkClip(asset, scene, result) {
  const gltf = await loadGlb(asset)
  const [clip] = gltf.animations
  const moving = Object.values(scene.physics.bodies).filter((b) => b.type !== 'fixed')
  assert.equal(clip.tracks.length, moving.length * 2)
  for (const track of clip.tracks) assert.equal(track.times.length, result.diagnostics.substeps + 1)
  const mixer = new AnimationMixer(gltf.scene)
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1)
  action.clampWhenFinished = true
  action.play()
  for (const frame of result.frames) {
    mixer.setTime(Math.fround(frame.time))
    for (const [name, pose] of Object.entries(frame.motion)) {
      const joint = gltf.scene.getObjectByName(name).parent
      const expected = new Vector3(...pose.centerMm)
      assert.ok(joint.position.distanceTo(expected) < 1e-5 * Math.max(1, expected.length()), name)
      const q = new Quaternion(...pose.orientation)
      assert.ok(joint.quaternion.clone().normalize().angleTo(q.normalize()) < 1e-5, name)
    }
  }
}
async function check(scene, steps) {
  const saved = run('replace', { base, label: scene.name, scene, select: [] })
  base = saved.revision
  const result = run('simulate', { revision: base, steps, stride: 1, impactLog: { limit: 1000 } })
  const { asset } = run('export_glb', { revision: base, motion: { steps } })
  await checkClip(asset, scene, result)
  // An impact audit deliberately exercises the separately orchestrated host.
  const receipts = []
  const world = await openPhysics(evaluate(scene), {
    auditImpacts: true,
    onImpact: (hit) => receipts.push(hit),
  })
  const game = await openPhysics(evaluate(scene))
  const before = intervals
  try {
    assert.equal(result.frames.length, steps + 1)
    for (const [i, frame] of result.frames.entries()) {
      if (i) {
        world.step()
        game.step()
      }
      assert.deepEqual(game.contacts(), world.contacts())
      assert.equal(frame.step, i)
      assert.deepEqual(frame.contacts, world.contacts())
      const active = result.contactSpans
        .filter((s) => s.firstStep <= i && i <= s.lastStep)
        .map((s) => s.pair)
      assert.deepEqual(active.sort(), world.contacts())
      for (const name of Object.keys(scene.physics.bodies)) {
        const expected = world.motion(name),
          observed = game.motion(name)
        for (const field of ['centerMm', 'orientation', 'velocityMmS', 'spinRadS']) {
          const label = [scene.name, i, name, field].join(' ')
          compare(frame.motion[name][field], expected[field], label)
          compare(observed[field], expected[field], 'game ' + label)
        }
      }
    }
    for (const [key, value] of Object.entries(result.diagnostics))
      assert.equal(value, world.diagnostics()[key], key)
    for (const [key, part] of Object.entries(result.changes.parts)) {
      const q = new Quaternion().setFromEuler(
        new Euler(...part.rotation.map((x) => (x * Math.PI) / 180)),
      )
      const expected = world.motion(key)
      assert.ok(Math.abs(q.dot(new Quaternion(...expected.orientation))) > 1 - 1e-10)
      compare(part.position, expected.centerMm, 'final position')
    }
    assert.equal(result.impactLog.total, receipts.length, scene.name)
    assert.equal(result.impactLog.events.length, Math.min(1000, receipts.length))
    result.impactLog.events.forEach((hit, i) => compareImpact(hit, receipts[i]))
    assert.equal(intervals - before, steps * result.substeps, scene.name)
    for (const [name, value] of Object.entries(game.diagnostics()))
      assert.deepEqual(value, world.diagnostics()[name], name)
    ticks += steps
    return result
  } finally {
    game.free()
    world.free()
  }
}
// This process owns its addon. Mirror every real session packet into the
// browser module and reject silent fallbacks, including after memory growth.
const addon = nativeRigid(),
  nativeStep = addon.world_v4
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const browser = variableBatch('world_v4', wasm)
const nativeGame = addon.game_v1
const gameKernel = fixedBatch('game_v1', 16, wasm)
let transitions = 0
addon.game_v1 = (packet) => {
  gameKernel.packet.set(packet)
  assert.equal(nativeGame(packet), 0)
  assert.equal(gameKernel.run(), 0)
  assert.deepEqual(gameKernel.packet, packet)
  transitions++
  return 0
}
function checkGame(scene, inputs, snapshot) {
  const { status, ticks, score, events, transforms } = snapshot
  const {
    centersMm,
    sensors,
    characters,
    camera,
    collisionOverrides,
    hidden = [],
    ...report
  } = run('replay_game', { scene, inputs })
  assert.deepEqual(sensors, snapshot.sensors)
  assert.deepEqual(characters, snapshot.characters)
  assert.deepEqual(collisionOverrides, snapshot.collisionOverrides)
  // Rust iterates attached parts by ID and the SDK follows authored order.
  // Visibility is a set. Event and sensor transition order remains significant.
  assert.deepEqual(hidden.toSorted(), snapshot.hidden.toSorted())
  if (snapshot.camera) {
    for (const key of ['eye', 'target']) compare(camera[key], snapshot.camera[key], 'camera.' + key)
    assert.equal(camera.span, snapshot.camera.span)
  } else assert.equal(camera, undefined)
  assert.deepEqual(report, { status, ticks, score, events })
  for (const [name, body] of Object.entries(scene.physics.bodies))
    if (body.type === 'dynamic' || body.walk) compare(centersMm[name], transforms[name].slice(12, 15), name)
}
async function checkTrace(scene, inputs, trace, positionTolerance = 1e-8) {
  const actual = run('replay_game', { scene, inputs, trace })
  const expected = await traceGame(evaluate(scene), {
    inputs,
    stride: 30,
    offset: 0,
    limit: 256,
    ...trace,
  })
  // Curved primitive normals can differ by roundoff. Compare measured
  // travel numerically and leave IDs, substeps and decisions exact.
  const pushes = (report) => [
    ...(report.breakpoint?.kind === 'walkPush' ? [report.breakpoint] : []),
    ...report.timeline.flatMap((row) => row.push ? [row.push] : []),
    ...report.samples.flatMap((sample) =>
      Object.values(sample.characters ?? {}).flatMap((actor) => actor.pushes ?? [])),
  ]
  const observedPushes = pushes(actual)
  const expectedPushes = pushes(expected)
  assert.equal(observedPushes.length, expectedPushes.length)
  observedPushes.forEach(({ distanceMm, deltaMm }, i) => {
    const target = expectedPushes[i]
    compare([distanceMm, ...deltaMm], [target.distanceMm, ...target.deltaMm], 'push travel')
    Object.assign(target, { distanceMm, deltaMm })
  })
  const { samples, ...summary } = actual
  const { samples: reference, ...full } = expected
  if (trace.impactLog) {
    const hits = (report) => [
      ...report.impactLog.events,
      ...report.timeline.map((entry) => entry.impact).filter(Boolean),
      ...(report.breakpoint?.impact ? [report.breakpoint.impact] : []),
    ]
    const copy = structuredClone(summary)
    const observed = hits(copy)
    const referenceHits = hits(full)
    assert.equal(observed.length, referenceHits.length)
    observed.forEach((hit, i) => {
      compareImpact(hit, referenceHits[i])
      Object.assign(hit, referenceHits[i])
    })
    assert.deepEqual(copy, full)
  } else assert.deepEqual(summary, full)
  assert.equal(samples.length, reference.length)
  for (const [i, sample] of samples.entries()) {
    const { objects, camera, ...outcome } = sample
    const { objects: expectedObjects, camera: expectedCamera, ...target } = reference[i]
    assert.deepEqual(outcome, target)
    assert.deepEqual(Object.keys(objects), Object.keys(expectedObjects))
    for (const [name, item] of Object.entries(objects)) {
      const matrix = expectedObjects[name].matrix
      compare(item.matrix.slice(0, 12), matrix.slice(0, 12), name + ' basis at ' + sample.tick)
      compare(item.matrix.slice(12), matrix.slice(12), name + ' position at ' + sample.tick, positionTolerance)
      assert.equal(item.visible, expectedObjects[name].visible)
      assert.deepEqual(item.collidesWith, expectedObjects[name].collidesWith)
    }
    if (expectedCamera) {
      for (const key of ['eye', 'target']) compare(camera[key], expectedCamera[key], 'trace ' + key)
      assert.equal(camera.span, expectedCamera.span)
    } else assert.equal(camera, undefined)
  }
  return actual
}
function verifyWalkingKernel(name, size) {
  const native = addon[name]
  const browser = fixedBatch(name, size, wasm)
  let calls = 0
  addon[name] = (packet) => {
    browser.packet.set(packet)
    const status = native(packet)
    assert.equal(browser.run(), status)
    compare(browser.packet, packet, name)
    calls++
    return status
  }
  return { count: () => calls, restore: () => { addon[name] = native } }
}
const pushesChecked = verifyWalkingKernel('walk_push_v1', 14)
const turnsChecked = verifyWalkingKernel('walk_turn_v1', 9)
const liftsChecked = verifyWalkingKernel('walk_lift_v1', 8)
const nativeController = addon.controller_v1
let controllerTicks = 0
const directional = fixedBatch('controller_v1', 8, wasm)
addon.controller_v1 = (packet) => {
  directional.packet.set(packet)
  const status = nativeController(packet)
  assert.equal(status, 0)
  assert.equal(directional.run(), status)
  compare(directional.packet, packet, 'directional')
  controllerTicks++
  return status
}
const nativeImpulse = addon.impulse_v1
const impulse = fixedBatch('impulse_v1', 42, wasm)
let impulses = 0
addon.impulse_v1 = (packet) => {
  impulse.packet.set(packet)
  const status = nativeImpulse(packet)
  assert.equal(status, 0)
  assert.equal(impulse.run(), status)
  compare(impulse.packet, packet, 'impulse')
  impulses++
  return status
}
let intervals = 0
addon.world_v4 = (packet) => {
  browser.resize(packet.length).set(packet)
  const count = nativeStep(packet)
  assert.ok(count >= 0)
  assert.equal(browser.run(), count)
  compare(
    browser.packet.subarray(
      0,
      intervalLayout.header + intervalLayout.stride * packet[0] + count + 2 * packet[21],
    ),
    packet.subarray(
      0,
      intervalLayout.header + intervalLayout.stride * packet[0] + count + 2 * packet[21],
    ),
    'wasm',
  )
  intervals++
  return count
}
try {
  const tray = JSON.parse(readFileSync(new URL('../examples/native-tray.json', import.meta.url)))
  await check(tray, 180)
  // Reframe the same integration steps as full ticks to inspect every
  // intermediate sample of the distributed asset, including rebounds.
  const physics = { ...tray.physics, dt: 1 / 240, substeps: 1 }
  const reference = run('simulate', { steps: 360, stride: 1, changes: { physics } })
  await checkClip('native-agent/tray.glb', tray, reference)
  for (const shape of ['box', 'cylinder']) {
    const scene = structuredClone(tray)
    scene.name = shape + ' drop'
    scene.parts.marble.shape = scene.physics.bodies.marble.shape = shape
    scene.physics.bodies.marble.velocity = [0, 0, 0]
    await check(scene, 80)
  }
  for (const timing of [undefined, 'entry']) {
    const scene = structuredClone(tray)
    scene.physics.bodies.marble.ccd = true
    if (timing) scene.physics.contactTiming = timing
    await check(scene, 90)
  }
  // Independent playback must preserve both the hit and the reversal,
  // even though the paddle returns to its starting pose within a tick.
  const paddle = JSON.parse(readFileSync(new URL('../verification/paddle.json', import.meta.url)))
  base = run('replace', { base, label: paddle.name, scene: paddle, select: [] }).revision
  const driven = run('simulate', { revision: base, steps: 1, stride: 1 })
  const pose = (x) => ({ centerMm: [x, 0, 5], orientation: [0, 0, 0, 1] })
  await checkClip(run('export_glb', { motion: { steps: 1 } }).asset, paddle, {
    diagnostics: driven.diagnostics,
    frames: [
      { time: 0.005, motion: { gate: pose(5), pip: pose(8) } },
      { time: 0.01, motion: { gate: pose(10), pip: pose(18) } },
      { time: 0.02, motion: { gate: pose(0), pip: pose(38) } },
    ],
  })
  // A solid proxy would block the opening and give the wrong normal on the ramp.
  const drop = (scene, ticks = 1) => run('replay_game', {
    scene, inputs: [{ ticks, x: 0, y: 0 }],
    trace: { stride: 1, watch: ['pip'], impactLog: { limit: 4 } },
  })
  for (const shape of ['sphere', 'box', 'cylinder']) {
    const throughHole = drop(extrusionCatch(0, shape))
    assert.equal(throughHole.impactLog.total, 0)
    compare(throughHole.samples.at(-1).objects.pip.matrix.slice(12, 15), [0, 0, -20], shape)
    const onCap = drop(extrusionCatch(24, shape))
    assert.equal(onCap.impactLog.total, 1)
    const event = onCap.impactLog.events[0]
    compare([event.seconds, event.normalImpulseKgMmS], [18 / 2000, 4000], shape)
    compare(onCap.samples.at(-1).objects.pip.matrix.slice(12, 15), [24, 0, 24], shape)
    const falling = meshCatch(-50, shape)
    falling.game.rules = []
    falling.physics.gravity[2] = -450
    falling.physics.bodies.pip.velocity[2] = 0
    for (const body of Object.values(falling.physics.bodies)) body.restitution = 0
    const rest = drop(falling, 120)
    compare([rest.impactLog.events[0].seconds], [Math.sqrt(36 / 450)], 'fall time')
    for (const frame of rest.samples.slice(15))
      compare(frame.objects.pip.matrix.slice(12, 15), [-50, 0, 2], shape + ' resting')
    const miss = drop(meshCatch(1, shape))
    assert.equal(miss.impactLog.total, 0)
    compare(miss.samples.at(-1).objects.pip.matrix.slice(12, 15), [1, 0, -20], shape)
    for (const rise of [0, 10]) {
      const hit = drop(meshCatch(-50, shape, rise))
      assert.equal(hit.impactLog.total, 1)
      const { seconds, normalImpulseKgMmS } = hit.impactLog.events[0]
      const closing = 2000 + rise / 0.02
      compare([seconds, normalImpulseKgMmS], [18 / closing, 2 * closing], shape)
      compare(hit.samples.at(-1).objects.pip.matrix.slice(12, 15), [-50, 0, 24 + 2 * rise], shape)
    }
  }
  const slope = drop(meshCatch(-32)).impactLog.events[0]
  compare(slope.normal, [-1 / Math.sqrt(10), 0, 3 / Math.sqrt(10)], 'bridge normal')
  compare(slope.impulseKgMmS, [-1200, 0, 3600], 'bridge reflection')
  const fast = structuredClone(tray)
  fast.physics.gravity = [0, 0, 0]
  fast.physics.substeps = 1
  fast.physics.contactTiming = 'entry'
  fast.parts.marble.position = [-40, 0, 10]
  Object.assign(fast.physics.bodies.marble, { velocity: [18000, 0, 0], ccd: true, restitution: 1 })
  fast.physics.bodies.stop.restitution = 1
  await check(fast, 1)
  // The stop face is at 54 mm. The ball centre travels from -40 to 48
  // before the perfectly elastic impact, then returns 62 mm within tick 1.
  const fastClip = await loadGlb(run('export_glb', { motion: { steps: 1 } }).asset)
  const translation = fastClip.animations[0].tracks.find((t) => t.name.endsWith('.position'))
  const impact = translation.times.indexOf(Math.fround(88 / 18000))
  assert.ok(impact > 0 && impact < translation.times.length - 1)
  assert.equal(translation.values[impact * 3], 48)
  assert.equal(translation.values.at(-3), -14)
  for (const shape of ['sphere', 'cylinder']) {
    const scene = structuredClone(fast)
    scene.physics.bodies.stop.shape = scene.parts.stop.shape = shape
    scene.parts.stop.dimensions = [12, 12, 12]
    await check(scene, 1)
  }
  const pair = structuredClone(fast)
  pair.physics.bodies.stop = { ...pair.physics.bodies.marble, velocity: [-18000, 0, 0] }
  pair.parts.stop.shape = 'sphere'
  pair.parts.stop.dimensions = [12, 12, 12]
  await check(pair, 1)
  // Both endpoints are clear. The rotating corner sweeps through a thin
  // overlap centred on 45 degrees, in a single scheduled interval.
  for (const moving of ['box', 'cylinder']) {
    for (const target of ['box', 'sphere', 'cylinder']) {
      const scene = structuredClone(fast)
      scene.name = moving + ' arc against ' + target
      delete scene.parts.tray
      delete scene.physics.bodies.tray
      Object.assign(scene.parts.marble, {
        shape: moving,
        rotation: [0, 44, 0],
        position: [0, 0, 0],
        dimensions: [2, 2, 2],
      })
      Object.assign(scene.physics.bodies.marble, {
        shape: moving,
        velocity: [0, 0, 0],
        angularVelocity: [0, (Math.PI / 90) * 120, 0],
      })
      Object.assign(scene.parts.stop, {
        shape: target,
        position: [1 + Math.SQRT2 - 0.00003, 0, 0],
        dimensions: [2, 2, 2],
      })
      scene.physics.bodies.stop.shape = target
      const hit = await check(scene, 1)
      assert.equal(hit.contactSpans.length, 1, scene.name)
      const counter =
        target === 'sphere'
          ? 'sphereSplits'
          : target === 'cylinder' || moving === 'cylinder'
            ? 'cylinderSplits'
            : 'boxSplits'
      assert.equal(hit.diagnostics[counter], 1, scene.name)
    }
  }
  for (const moving of ['box', 'cylinder']) {
    for (const target of ['box', 'cylinder']) {
      const scene = structuredClone(pair)
      scene.name = moving + ' versus ' + target
      scene.parts.marble.shape = scene.physics.bodies.marble.shape = moving
      scene.parts.stop.shape = scene.physics.bodies.stop.shape = target
      const hit = await check(scene, 1)
      assert.equal(hit.contactSpans.length, 1, scene.name)
    }
  }
  const roller = structuredClone(tray)
  roller.name = 'Sliding cylinder'
  roller.parts.marble.shape = roller.physics.bodies.marble.shape = 'cylinder'
  roller.parts.marble.rotation = [90, 0, 0]
  roller.parts.marble.position = [-40, 0, 6]
  roller.physics.bodies.marble.ccd = true
  roller.physics.contactTiming = 'entry'
  await check(roller, 45)
  // World and local forces share tick boundaries, even with multiple
  // authored substeps. The second force starts before the first expires.
  for (const axis of [undefined, 'locked', 'z', 'y', 'x']) {
    const scene = structuredClone(tray)
    scene.name = 'Off-centre load ' + (axis ?? 'free')
    const spec = scene.physics.bodies.marble
    spec.ccd = true
    scene.parts.marble.shape = spec.shape = 'box'
    if (axis) spec.rotationAxis = axis
    scene.physics.forces = [
      {
        target: 'marble',
        start: 4,
        end: 10,
        newtons: [0.015, 0, 0],
        space: 'local',
        at: { local: [0, 2, 1] },
      },
      { target: 'marble', start: 2, end: 6, newtons: [0.01, 0.005, 0], at: { world: [-28, 1, 47] } },
    ]
    await check(scene, 12)
  }
  const accelerated = structuredClone(tray)
  accelerated.physics.gravity = [0, 0, 0]
  accelerated.physics.bodies.marble.ccd = true
  accelerated.physics.bodies.marble.velocity = [0, 0, 0]
  accelerated.parts.marble.position = [-40, 0, 10]
  accelerated.physics.contactTiming = 'entry'
  accelerated.physics.forces = [{ target: 'marble', start: 1, end: 1, newtons: [32, 0, 0] }]
  const pushed = await check(accelerated, 3)
  assert.equal(pushed.contactSpans[0].firstStep, 1)
  const kick = structuredClone(tray)
  kick.name = 'Off-centre impulses'
  kick.physics.gravity = [0, 0, 0]
  kick.physics.bodies.marble.velocity = [0, 0, 0]
  kick.physics.bodies.marble.mass = 2
  kick.physics.impulses = [
    { target: 'marble', step: 4, vector: [0, 2, 0], at: { local: [2, 0, 0] } },
    { target: 'marble', step: 2, vector: [20, 0, 0], at: { world: [-40, 3, 50] } },
    { target: 'marble', step: 2, vector: [4, 0, 0] },
  ]
  const first = await check(kick, 6)
  const hit = first.frames[2].motion.marble
  assert.equal(hit.velocityMmS[0], 12)
  assert.ok(Math.abs(hit.spinRadS[2] + 60 / 28.8) < 1e-10)
  const push = structuredClone(pair)
  push.name = 'Face contact push'
  delete push.parts.tray
  delete push.physics.bodies.tray
  push.parts.stop.position = [-28, 0, 10]
  for (const name of ['stop', 'marble']) {
    push.parts[name].shape = 'box'
    Object.assign(push.physics.bodies[name], {
      shape: 'box',
      restitution: 0,
      velocity: [0, 0, 0],
      mass: 1,
      rotationAxis: 'locked',
    })
  }
  push.physics.impulses = [{ target: 'marble', step: 2, vector: [120, 0, 0] }]
  const transfer = await check(push, 4)
  for (const name of ['marble', 'stop']) {
    const body = transfer.frames[2].motion[name]
    assert.ok(Math.abs(body.velocityMmS[0] - 60) < 1e-9)
    assert.ok(Math.abs(body.centerMm[0] - push.parts[name].position[0] - 0.5) < 1e-9)
  }
  assert.equal(impulses, 8)
  // More than 64 simultaneous contacts exercises paging and sweep ordering.
  const dense = structuredClone(tray)
  delete dense.parts.stop
  delete dense.physics.bodies.stop
  const ball = dense.parts.marble,
    spec = dense.physics.bodies.marble
  delete dense.parts.marble
  delete dense.physics.bodies.marble
  for (let i = 0; i < 72; i++) {
    const id = 'ball' + i
    dense.parts[id] = {
      ...ball,
      dimensions: [2, 2, 2],
      position: [(i % 12) * 4 - 22, Math.floor(i / 12) * 4 - 10, 1],
    }
    dense.physics.bodies[id] = { ...spec, velocity: [0, 0, 0], restitution: 0 }
  }
  await check(dense, 8)
  for (const { scene } of bentScenes(100)) {
    delete scene.game
    for (const body of Object.values(scene.physics.bodies)) body.ccd = false
    await check(scene, 3)
  }
  const cargo = JSON.parse(readFileSync(new URL('../examples/cargo-push.json', import.meta.url)))
  const { inputs } = JSON.parse(
    readFileSync(new URL('../examples/replays/cargo-push.json', import.meta.url)),
  )
  const { game, ...scene } = cargo
  base = run('replace', { base, scene, label: scene.name, select: [] }).revision
  const target = game.player
  for (const sequence of [
    inputs,
    [
      { x: 1, y: -1, ticks: 25 },
      { x: -0.25, y: 0.4, ticks: 40 },
      { x: 0, y: 0, ticks: 20 },
    ],
  ]) {
    const control = { target, ...game.entities[target].controller, inputs: sequence }
    const steps = sequence.reduce((sum, r) => sum + r.ticks, 0)
    const result = run('simulate', { steps, stride: 1, control })
    const { asset } = run('export_glb', { motion: { steps, control } })
    await checkClip(asset, scene, result)
    const session = await createSession(evaluate(cargo))
    try {
      runInputs(session, sequence, (tick) => {
        const state = session.snapshot()
        for (const name of [target, 'crate'])
          compare(state.transforms[name].slice(12, 15), result.frames[tick].motion[name].centerMm, name)
        ticks++
        return false
      })
      checkGame(cargo, sequence, session.snapshot())
      if (sequence === inputs) {
        assert.equal(session.snapshot().status, 'won')
        assert.equal(result.contactSpans.find((s) => s.pair.join('/') === 'crate/dock').firstStep, 165)
      }
    } finally {
      session.free()
    }
  }
  assert.equal(controllerTicks, 250)
  // Compare every prefix, including the triggering tick, overlap and coast.
  const loaded = structuredClone(cargo)
  delete loaded.physics.bodies.crate.rotationAxis
  loaded.physics.substeps = 3
  loaded.physics.forces = [{ target: 'crate', start: 2, end: 3, newtons: [0, 0.5, 0] }]
  loaded.game.rules = [
    {
      on: { type: 'action' },
      actions: [
        {
          type: 'force',
          target: 'crate',
          ticks: 4,
          newtons: [1, 0, 0],
          space: 'local',
          at: { local: [0, 3, 0] },
        },
      ],
    },
    {
      on: { type: 'timer', ticks: 2 },
      once: true,
      actions: [
        { type: 'force', target: 'crate', ticks: 1, newtons: [0, -1, 0], at: { world: [-12, 0, 6] } },
      ],
    },
  ]
  const held = await createSession(evaluate(loaded))
  try {
    const sequence = []
    for (let tick = 1; tick <= 10; tick++) {
      const input = { x: 0, y: 0, action: tick === 1 || tick === 4, ticks: 1 }
      sequence.push(input)
      runInputs(held, [input])
      checkGame(loaded, sequence, held.snapshot())
    }
    assert.deepEqual(
      held
        .snapshot()
        .events.filter((e) => e.type === 'force')
        .map((e) => e.tick),
      [1, 2, 4],
    )
  } finally {
    held.free()
  }
  // Two sensors cross in authored order, one on a moving parent. The tug
  // traverses the first sphere between samples and ends inside the second.
  const gates = structuredClone(cargo)
  gates.physics.bodies.tug.velocity = [1000, 0, 0]
  gates.physics.bodies.crate.velocity = [100, 0, 0]
  gates.parts.zip = {
    shape: 'box',
    dimensions: [1, 1, 1],
    material: 'dock',
    parent: 'tug',
    position: [21, 0, 2],
  }
  gates.parts.arrival = { shape: 'box', dimensions: [1, 1, 1], material: 'dock', position: [-30, 0, 4] }
  gates.game.entities = {
    zip: { sensor: { radius: 1, watch: 'crate' } },
    arrival: { sensor: { radius: 2, watch: 'tug' } },
  }
  gates.game.goal = 3
  gates.game.rules = [
    { on: { type: 'exit', entity: 'zip', other: 'crate' }, actions: [{ type: 'score', amount: 1 }] },
    { on: { type: 'enter', entity: 'arrival' }, actions: [{ type: 'score', amount: 1 }] },
    { on: { type: 'exit', entity: 'arrival' }, actions: [{ type: 'score', amount: 1 }] },
  ]
  const crossing = await createSession(evaluate(gates))
  try {
    const sequence = [{ x: 0, y: 0, ticks: 3 }]
    runInputs(crossing, sequence)
    const snapshot = crossing.snapshot()
    assert.deepEqual(
      snapshot.events.slice(0, 3).map((e) => [e.type, e.entity]),
      [
        ['enter', 'zip'],
        ['exit', 'zip'],
        ['enter', 'arrival'],
      ],
    )
    assert.equal(snapshot.status, 'won')
    checkGame(gates, sequence, snapshot)
  } finally {
    crossing.free()
  }
  const beacon = JSON.parse(readFileSync(new URL('../examples/beacon-steps.json', import.meta.url)))
  const jump = JSON.parse(readFileSync(new URL('../examples/replays/beacon-steps.json', import.meta.url)))
  for (const substeps of [1, 2, 4, 8]) {
    beacon.physics.substeps = substeps
    for (const inputs of [jump.inputs, [{ x: 1, y: 0, ticks: 147 }]]) {
      const path = await checkTrace(beacon, inputs, { stride: Math.ceil(substeps / 2), watch: ['pip'] })
      assert.equal(path.samples.at(-1).status, inputs === jump.inputs ? 'won' : 'lost')
      const session = await createSession(evaluate(beacon))
      try {
        runInputs(session, inputs)
        checkGame(beacon, inputs, session.snapshot())
      } finally {
        session.free()
      }
    }
  }
  beacon.physics.substeps = 1
  const crossingSearch = {
    inputs: [{ x: 1, y: 0, ticks: 147 }],
    from: 44,
    through: 72,
    hold: 1,
    substeps: [1, 2, 4, 8],
  }
  const window = run('time_action', { scene: beacon, ...crossingSearch })
  assert.deepEqual(window, await timeAction(evaluate(beacon), crossingSearch))
  assert.deepEqual(window.shared, [{ from: 49, through: 67 }])
  assert.equal(window.selected, 58)
  assert.equal(run('replay_game', { scene: beacon, ...window.replay }).status, 'won')
  const tide = JSON.parse(readFileSync(new URL('../examples/tide-dial.json', import.meta.url)))
  const ride = JSON.parse(readFileSync(new URL('../examples/replays/tide-dial.json', import.meta.url)))
  const tilt = JSON.parse(readFileSync(new URL('../examples/patches/tide-dial-tilt.json', import.meta.url)))
  const follow = { stride: 1, watch: ['rider', 'dial', 'hand'] }
  // The SDK uses a convex cast for tilted cylinders. Allow 0.1 nanometres
  // in translation only. Ground, sensor and rule transitions must match exactly.
  for (const [scene, ticks] of [[tide, 123], [{ ...tide, ...tilt }, 126]]) {
    const rideTrace = await checkTrace(scene, ride.inputs, follow, scene === tide ? 1e-8 : 1e-7)
    assert.equal(rideTrace.samples.at(-1).tick, ticks)
    assert.equal(rideTrace.samples.at(-1).status, 'won')
  }
  const early = await checkTrace(tide, [{ x: 0, y: 1, ticks: 150, action: true }], follow)
  assert.equal(early.samples.at(-1).status, 'lost')
  assert.equal(early.samples.at(-1).tick, 46)
  const loop = await checkTrace(tide, [{ x: 0, y: 0, ticks: 450 }], { ...follow, stride: 5 })
  assert.equal(loop.samples.at(-1).characters.rider.ground, 'dial')
  compare(loop.samples.at(-1).objects.rider.matrix.slice(12, 15), [0, 12, 3], 'after loop')
  for (const gap of [5, 0.03]) {
    for (const substeps of [1, 4, 8]) {
      const lift = diagonalLift()
      lift.parts.pip.position[2] = 7 + gap
      lift.physics.substeps = substeps
      const run = await checkTrace(lift, [{ x: 0, y: 0, ticks: 1 }], {
        watch: ['pip'], stop: { kind: 'walkPush', entity: 'pip' },
      })
      const touch = 2 * gap / (24 + Math.sqrt(24 ** 2 + 0.25 * gap))
      const final = run.samples.at(-1)
      compare(final.objects.pip.matrix.slice(12, 15), [2 - 12 * touch, 6 - 6 * touch, 31], 'lift landing')
      compare([run.breakpoint.distanceMm], [24 * (Math.ceil(touch * substeps) / substeps - touch)], 'lift push')
      assert.equal(final.characters.pip.ground, 'gate')
      assert.equal(run.samples.at(-1).status, 'won')
    }
  }
  assert.ok(pushesChecked.count() > 0 && liftsChecked.count() > 0)
  for (const mesh of [false, true]) {
    const ceiling = tiltingPlatform({ mesh, angle: -20 })
    ceiling.parts.gate.position[2] = 15
    const pressed = await checkTrace(ceiling, [{ x: 0, y: 0, ticks: 1 }], { watch: ['pip'] })
    const below = pressed.samples.at(-1)
    compare(below.objects.pip.matrix.slice(12, 15), [-10, 0, 16 - landingHeight(20, 0)], 'tilting ceiling')
    assert.equal(below.characters.pip.blocked, true)
    assert.equal(below.characters.pip.ground, null)
    for (const { angle, rise, roll } of [
      { angle: 20, rise: 0, roll: false },
      { angle: 20, rise: 1, roll: true },
      { angle: 180, rise: 0, roll: false },
    ]) {
      const deck = tiltingPlatform({ mesh, angle, rise, roll })
      const trace = await checkTrace(deck, [{ x: 0, y: 0, ticks: 1 }], {
        watch: ['pip'], stop: { kind: 'walkPush', entity: 'pip' },
      })
      const final = trace.samples.at(-1)
      assert.equal(trace.breakpoint.source, 'gate')
      if (angle === 180) {
        assert.equal(final.characters.pip.grounded, false)
        assert.equal(final.characters.pip.ground, null)
      } else {
        const height = landingHeight(angle, rise)
        compare(final.objects.pip.matrix.slice(12, 15), roll ? [0, 10, height] : [-10, 0, height], 'tilting deck')
        assert.equal(final.characters.pip.ground, 'gate')
        if (mesh) assert.ok([8, 9].includes(final.characters.pip.groundTriangle))
      }
    }
  }
  assert.ok(turnsChecked.count() > 0)
  const gateScene = JSON.parse(readFileSync(new URL('../verification/swing-gate.json', import.meta.url)))
  const gateWatch = { entity: 'pip', source: 'gate', minDistanceMm: 10 }
  gateScene.parts.gate.position = [-25, 0, 5]
  gateScene.animation.tracks = [{
    target: 'parts.gate.position',
    keys: [{ time: 0, value: [-25, 0, 5] }, { time: gateScene.physics.dt, value: [0, 0, 5] }],
  }]
  gateScene.game.rules = [{ on: { type: 'walkPush', ...gateWatch }, actions: [{ type: 'score', amount: 1 }] }]
  const pushedTrace = await checkTrace(gateScene, [{ x: 0, y: 0, ticks: 5 }], {
    stride: 5, stop: { kind: 'walkPush', ...gateWatch },
  })
  assert.equal(pushedTrace.breakpoint.tick, 1)
  assert.equal(pushedTrace.samples.at(-1).status, 'won')
  for (const position of [[-50, 0, 5], [1, 0, 13], [33, 0, 18]]) {
    const rotated = await checkTrace(turningBridge(position), [{ ticks: 60, x: 0, y: 0 }], {
      stride: 1, watch: ['pip', 'deck'],
    })
    const last = rotated.samples.at(-1)
    if (position[0] === 1) {
      assert.equal(last.status, 'lost')
      assert.equal(last.characters.pip.ground, null)
    } else {
      assert.equal(last.characters.pip.ground, 'deck')
      assert.equal(last.characters.pip.groundTriangle, position[0] < 0 ? 0 : 10)
    }
  }
  const meshLift = diagonalLift()
  meshLift.physics.bodies.gate.contactSurface = 'mesh'
  const liftContact = await checkTrace(meshLift, [{ x: 0, y: 0, ticks: 1 }], {
    stop: { kind: 'support', phase: 'begin', entity: 'pip', ground: 'gate', triangles: [8, 9] },
  })
  assert.equal(liftContact.breakpoint.triangle, 8)
  const sky = JSON.parse(readFileSync(new URL('../examples/skywell.json', import.meta.url)))
  const bridge = JSON.parse(readFileSync(new URL('../examples/replays/skywell.json', import.meta.url)))
  const landing = { entity: 'pip', phase: 'begin', ground: 'deck', triangles: [10, 11] }
  const sparse = { stride: 100, stop: { kind: 'support', ...landing } }
  const path = await checkTrace(sky, bridge.inputs, { stride: 1, watch: ['pip'] })
  assert.equal(path.samples.at(-1).tick, 89)
  assert.equal(path.samples.at(-1).status, 'won')
  const fall = await checkTrace(sky, [{ x: 1, y: 0, ticks: 120 }], { stride: 1, watch: ['pip'] })
  assert.equal(fall.samples.at(-1).status, 'lost')
  sky.game.rules = [{ on: { type: 'support', ...landing }, actions: [{ type: 'score', amount: 1 }] }]
  for (const substeps of [1, 4]) {
    sky.physics.substeps = substeps
    const landed = await checkTrace(sky, bridge.inputs, sparse)
    assert.equal(landed.breakpoint.tick, 68)
    assert.equal(landed.breakpoint.triangle, 11)
    assert.equal(landed.samples.at(-1).status, 'won')
    const departure = await checkTrace(sky, bridge.inputs, {
      stride: 100, stop: { kind: 'support', entity: 'pip', phase: 'end' },
    })
    assert.equal(departure.breakpoint.tick, 37)
  }
  const signal = JSON.parse(readFileSync(new URL('../examples/signal-run.json', import.meta.url)))
  const pads = JSON.parse(readFileSync(new URL('../examples/replays/signal-run.json', import.meta.url)))
  const puck = await checkTrace(signal, pads.inputs, { stride: 1, watch: ['disc'] })
  assert.equal(puck.samples.at(-1).status, 'won')
  const left = await checkTrace(signal, pads.inputs, {
    stop: { kind: 'sensor', entity: 'pad0', other: 'disc', phase: 'end' },
  })
  assert.equal(left.breakpoint.tick, 37)
  for (const inputs of [pads.inputs, [{ x: 1, y: 1, ticks: 36 }], [{ x: 1, y: 0, ticks: 200 }]]) {
    const session = await createSession(evaluate(signal))
    try {
      runInputs(session, inputs)
      checkGame(signal, inputs, session.snapshot())
    } finally {
      session.free()
    }
  }
  const glide = JSON.parse(readFileSync(new URL('../examples/glide-relay.json', import.meta.url)))
  const route = JSON.parse(
    readFileSync(new URL('../examples/replays/glide-relay.json', import.meta.url)),
  )
  // Move one press while preserving the other and intersect successes across
  // physics resolutions and total body masses. Compare the complete report.
  const timing = {
    ...route,
    press: 2,
    from: 426,
    through: 445,
    substeps: [4, 1, 4],
    payloads: [{ glider: 1.02 }],
  }
  const frame = evaluate(glide)
  for (const options of [
    timing,
    { ...timing, from: 431, through: 433 },
    { ...route, from: 58, through: 72, press: 2, hold: 3, rule: 0 },
    { inputs: [{ x: 0, y: 0, ticks: 10 }], from: 3, through: 6, rule: 0 },
  ]) {
    const result = run('time_action', { scene: glide, ...options })
    assert.deepEqual(result, await timeAction(frame, options))
    if (options === timing) {
      assert.deepEqual(result.shared, [{ from: 426, through: 430 }])
      assert.equal(result.selected, 428)
      assert.equal(run('replay_game', { scene: glide, ...result.replay }).status, 'won')
    }
  }
  for (const [sequence, outcome] of [
    [route.inputs, { ticks: 475, score: 2, status: 'won' }],
    [[{ x: 0, y: 0, ticks: 560 }], { ticks: 560, score: 0, status: 'lost' }],
  ]) {
    const flight = await createSession(evaluate(glide))
    try {
      runInputs(flight, sequence)
      assert.deepEqual(flight.outcome(), outcome)
      checkGame(glide, sequence, flight.snapshot())
    } finally {
      flight.free()
    }
  }
  const orchard = JSON.parse(readFileSync(new URL('../examples/orchard.json', import.meta.url)))
  const harvest = JSON.parse(readFileSync(new URL('../examples/replays/orchard.json', import.meta.url)))
  const startIntervals = intervals
  const orchardTrace = await checkTrace(orchard, harvest.inputs, {
    watch: ['moon', 'door', 'sun0_core'],
    stride: 1,
  })
  const win = orchardTrace.samples.at(-1)
  assert.equal(win.status, 'won')
  assert.equal(win.tick, 637)
  assert.equal(win.objects.door.visible, false)
  assert.equal(intervals - startIntervals, win.tick)
  // Exercise an attached hierarchy, a sensor watching the paused player, and
  // scheduled and scripted loads which must not accumulate while it is absent.
  const pause = structuredClone(glide)
  pause.parts.canopy.parent = 'nose'
  pause.parts.first.position = pause.parts.glider.position
  pause.game.entities.glider = { controller: { speed: 32, response: 5 } }
  pause.physics.forces = [{ target: 'glider', newtons: [0.1, 0, 0], start: 3, end: 6 }]
  pause.physics.impulses = [{ target: 'glider', vector: [90, 0, 0], step: 4 }]
  pause.game.rules = [
    {
      once: true,
      on: { type: 'timer', ticks: 2 },
      actions: [
        { type: 'enable', target: 'glider', value: false },
        { type: 'impulse', target: 'glider', vector: [100, 0, 0] },
        { type: 'force', target: 'glider', newtons: [1, 0, 0], ticks: 10 },
      ],
    },
    {
      once: true,
      on: { type: 'timer', ticks: 5 },
      actions: [{ type: 'enable', target: 'glider', value: true }],
    },
  ]
  const pauseInput = [{ x: 1, y: 0, ticks: 9 }]
  const pauseStart = intervals
  const frozen = await checkTrace(pause, pauseInput, { stride: 1, watch: ['glider', 'canopy', 'nose'] })
  assert.equal(intervals - pauseStart, 9)
  assert.equal(frozen.samples[2].objects.canopy.visible, false)
  assert.equal(frozen.samples[5].objects.canopy.visible, true)
  assert.deepEqual(frozen.samples[2].objects.glider.matrix, frozen.samples[5].objects.glider.matrix)
  assert.notDeepEqual(frozen.samples[5].objects.glider.matrix, frozen.samples[6].objects.glider.matrix)
  await checkTrace(pause, pauseInput, { stride: 1, watch: ['glider'], impactLog: {} })
  const tempo = JSON.parse(readFileSync(new URL('../examples/tempo.json', import.meta.url)))
  const strikes = JSON.parse(readFileSync(new URL('../examples/replays/tempo.json', import.meta.url)))
  const rhythm = await checkTrace(tempo, strikes.inputs, {
    stride: 250,
    impactLog: { offset: 1, limit: 1 },
  })
  assert.equal(rhythm.samples.at(-1).tick, 543)
  assert.equal(rhythm.impactLog.nextOffset, 2)
  const amber = await checkTrace(tempo, strikes.inputs, {
    stop: { kind: 'rule', index: 1, decision: 'fired' },
    impactLog: { minClosingMmS: 45, limit: 1 },
  })
  assert.equal(amber.breakpoint.tick, 391)
  assert.equal(amber.impactLog.total, 1)
  const pushes = await checkTrace(cargo, inputs, { impactLog: { pair: ['crate', 'tug'], limit: 500 } })
  assert.ok(pushes.impactLog.events.some((hit) => hit.subdivision === 0))
  const prism = JSON.parse(readFileSync(new URL('../examples/prism-lock.json', import.meta.url)))
  const unlock = JSON.parse(
    readFileSync(new URL('../examples/replays/prism-lock.json', import.meta.url)),
  )
  const locks = await createSession(evaluate(prism))
  try {
    const prefix = []
    for (const command of unlock.inputs) {
      prefix.push(command)
      runInputs(locks, [command])
      checkGame(prism, prefix, locks.snapshot())
    }
    assert.deepEqual(locks.outcome(), { status: 'won', ticks: 422, score: 3 })
  } finally {
    locks.free()
  }
  const switched = await checkTrace(prism, unlock.inputs, {
    watch: ['pearl', 'coral_lamp', 'foam_lamp'],
    stride: 1,
  })
  assert.deepEqual(switched.samples[121].objects.pearl.collidesWith, ['default', 'foam'])
  assert.deepEqual(switched.samples[347].objects.pearl.collidesWith, ['default', 'coral'])
  assert.equal(switched.samples.at(-1).objects.pearl.collidesWith, undefined)
  const filtered = structuredClone(scene)
  filtered.physics.bodies.crate.layer = 'cargo'
  filtered.physics.bodies.tug.collidesWith = ['default']
  filtered.physics.bodies.tug.velocity = [200, 0, 0]
  const pass = await check(filtered, 25)
  assert.deepEqual(pass.contactSpans, [])
  filtered.physics.bodies.tug.collidesWith = ['cargo']
  const allowedPush = await check(filtered, 25)
  assert.deepEqual(allowedPush.contactSpans[0].pair, ['crate', 'tug'])
  const lantern = JSON.parse(readFileSync(new URL('../examples/lantern-run.json', import.meta.url)))
  const lanternRun = JSON.parse(
    readFileSync(new URL('../examples/replays/lantern-run.json', import.meta.url)),
  )
  const rolling = await createSession(evaluate(lantern))
  try {
    const prefix = []
    for (const command of lanternRun.inputs) {
      prefix.push(command)
      runInputs(rolling, [command])
      checkGame(lantern, prefix, rolling.snapshot())
    }
    const result = rolling.snapshot()
    assert.equal(result.status, 'won')
    assert.equal(result.hidden.length, 12)
    assert.ok(result.camera.target[0] > 110)
  } finally {
    rolling.free()
  }
  const respawn = structuredClone(cargo)
  respawn.parts.chase = {
    shape: 'box',
    dimensions: [1, 1, 1],
    position: [3, 0, 5],
    parent: 'tug',
    material: 'brass',
  }
  respawn.game.invisibleMeshes = ['chase']
  respawn.game.follow = { entity: 'chase', axes: 'xz', halfLife: 0.25, deadZone: [1, 0, 0] }
  respawn.game.rules = [{ on: { type: 'action' }, actions: [{ type: 'reset', target: 'tug' }] }]
  const fresh = await createSession(evaluate(respawn))
  try {
    const prefix = []
    for (const command of [
      { x: 1, y: 0, ticks: 50 },
      { x: 0, y: 0, ticks: 1, action: true },
      { x: 1, y: 0, ticks: 25 },
    ]) {
      prefix.push(command)
      runInputs(fresh, [command])
      checkGame(respawn, prefix, fresh.snapshot())
      if (command.action) assert.deepEqual(fresh.snapshot().camera.target, [-37, 0, 9])
    }
  } finally {
    fresh.free()
  }
  const timed = structuredClone(cargo)
  timed.game.goal = 3
  timed.game.rules = [
    {
      on: { type: 'action' },
      actions: [
        { type: 'score', amount: 1 },
        { type: 'impulse', target: 'crate', vector: [3, 0, 0] },
      ],
    },
    {
      on: { type: 'timer', ticks: 1 },
      once: true,
      minScore: 1,
      actions: [{ type: 'score', amount: 1 }],
    },
    {
      on: { type: 'timer', ticks: 1 },
      touching: ['crate', 'dock'],
      actions: [{ type: 'finish', status: 'won' }],
    },
    {
      on: { type: 'timer', ticks: 1 },
      minScore: 3,
      actions: [
        { type: 'finish', status: 'lost' },
        { type: 'score', amount: 20 },
      ],
    },
  ]
  const taps = [
    { x: 0, y: 0, action: true, ticks: 3 },
    { x: 0, y: 0, ticks: 2 },
    { x: 0, y: 0, action: true, ticks: 10 },
  ]
  const play = await createSession(evaluate(timed))
  try {
    runInputs(play, taps)
    assert.deepEqual(play.outcome(), { ticks: 6, score: 3, status: 'lost' })
    checkGame(timed, taps, play.snapshot())
    ticks += 6
  } finally {
    play.free()
  }
  assert.ok(transitions > 500)
  const firstContact = await checkTrace(cargo, inputs, {
    watch: ['tug', 'crate'],
    stride: 10,
    stop: { kind: 'event', type: 'contact', entity: 'tug' },
  })
  assert.equal(firstContact.samples.at(-1).tick, 29)
  await checkTrace(glide, route.inputs, {
    watch: ['glider', 'nose', 'second'],
    stride: 37,
    offset: 4,
    limit: 3,
  })
  await checkTrace(lantern, lanternRun.inputs, {
    watch: ['pearl', 'lamp0_globe', 'lamp3_globe'],
    stride: 41,
  })
  for (const [scene, recording, tick] of [
    [cargo, inputs, 29],
    [glide, route.inputs, 205],
    [orchard, harvest.inputs, 320],
    [pause, pauseInput, 3],
    [prism, unlock.inputs, 121],
    [lantern, lanternRun.inputs, 0],
    [lantern, lanternRun.inputs, 165],
    [lantern, lanternRun.inputs, 660],
  ]) {
    base = run('replace', { base, scene, label: scene.name, select: [] }).revision
    const replay = { inputs: recording, tick }
    const actual = evaluate(run('sample', { revision: base, replay }))
    const expected = evaluate(await freezeGame(scene, replay))
    for (const key of ['eye', 'target'])
      compare(actual.scene.camera[key], expected.scene.camera[key], key)
    const objects = actual.model.objects
    assert.deepEqual(Object.keys(objects).sort(), Object.keys(expected.model.objects).sort())
    for (const [name, object] of Object.entries(objects))
      compare(object.matrix, expected.model.objects[name].matrix, name)
    const glb = await loadGlb(run('export_glb', { revision: base, replay }).asset)
    assert.equal(glb.animations.length, 0)
    const meshes = []
    glb.scene.traverse((node) => {
      if (node.isMesh) meshes.push(node)
    })
    assert.equal(meshes.length, Object.keys(objects).length)
    for (const mesh of meshes)
      compare(mesh.matrix.elements, expected.model.objects[mesh.name].matrix, mesh.name)
  }
  for (const decision of ['once', 'touching', 'minScore', 'fired']) {
    const index = { once: 1, touching: 2, minScore: 3, fired: 0 }[decision]
    const stopped = await checkTrace(timed, taps, {
      stride: 30,
      offset: 500,
      limit: 1,
      stop: { kind: 'rule', index, decision },
    })
    assert.equal(stopped.breakpoint.decision, decision)
    assert.equal(stopped.timeline.length, 0)
  }
  console.log(
    JSON.stringify({ scenes: base, ticks, intervals, impulses, controllerTicks, pushContacts: pushesChecked.count(), liftChecks: liftsChecked.count(), turnChecks: turnsChecked.count(), transitions, peak }),
  )
} finally {
  addon.game_v1 = nativeGame
  pushesChecked.restore()
  turnsChecked.restore()
  liftsChecked.restore()
  addon.controller_v1 = nativeController
  addon.impulse_v1 = nativeImpulse
  addon.world_v4 = nativeStep
  rmSync(home, { recursive: true, force: true })
}
