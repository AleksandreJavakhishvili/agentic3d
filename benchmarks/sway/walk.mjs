// Four alternating steps with separate landing anchors. Dimensions in mm.
import { readFileSync, writeFileSync } from 'node:fs'
import { animateChains, evaluate, fitBalance, glb, optimizeMotion } from '../../src/sdk.js'
import { AnimationMixer, Box3, LoopOnce } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { upperBody, fullBody, supportCheck, rotatingLoads, rates, bindLegs } from './loads.mjs'
const optimize = process.argv.includes('--optimize')
const dense = optimize || process.argv.includes('--dense')
const scene = JSON.parse(readFileSync(new URL('agentic3d/result.json', import.meta.url)))
const sides = ['left', 'right']
const tall = process.argv.includes('--tall')
const balanced = dense || tall || process.argv.includes('--balanced')
const rise = bindLegs(scene, tall)
const tracks = [],
  chains = [],
  contacts = []
const track = (target, keys) =>
  tracks.push({
    target: 'parts.' + target,
    interpolation: 'smootherstep',
    keys: keys.map(([time, ...value]) => ({ time, value })),
  })
const parent = (name, id) => {
  const part = scene.parts[name]
  part.position = part.position.map((v, i) => v - scene.parts[id].position[i])
  part.parent = id
}
const stride = 40
const body = [[0, 0, 0, 184]]
for (let k = 0; k < 4; k++) {
  body.push(
    [k / 2 + 0.25, k % 2 ? -18 : 18, -stride * (k + 0.5), 189],
    [(k + 1) / 2, 0, -stride * (k + 1), 181],
  )
}
track('body.position', body)
track(
  'head.rotation',
  body.map(([t, x]) => [t, 0, -x / 9, x / 4]),
)
for (const [i, side] of sides.entries()) {
  const sole = side + 'Sole'
  parent(side + 'Boot', sole)
  parent(side + 'Ankle', sole)
  parent(side + 'Hand', side + 'Arm')
  const [x, y, z] = scene.parts[sole].position
  const keys = [[0, x, y, z]]
  let last = 0,
    from = y
  for (let k = i; k < 4; k += 2) {
    const start = k / 2 + 1 / 12,
      end = (k + 1) / 2 - 1 / 12
    const to = y - stride * (k >= 2 ? 4 : k + 1.5)
    contacts.push({ object: sole, start: last, end: start, ground: true })
    keys.push([start, x, from, z], [k / 2 + 0.25, x, (from + to) / 2, z + 16], [end, x, to, z])
    last = end
    from = to
  }
  contacts.push({ object: sole, start: last, end: 2, ground: true })
  keys.push([2, x, from, z])
  track(sole + '.position', keys)
  track(
    side + 'Arm.rotation',
    Array.from({ length: 5 }, (_, k) => [k / 2, k === 0 || k === 4 ? 0 : 24 * (-1) ** (k + i), 0, 0]),
  )
  chains.push({
    parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((n) => side + n),
    bend: [0, -1, 0],
  })
}
let animation = { duration: 2, loop: false, tracks }
const support = {
  mode: 'keys',
  root: 'body',
  objects: sides.map((s) => s + 'Sole'),
  planeZ: 0,
  minContacts: 1,
  minMargin: dense ? 6 : 2,
  maxShiftMm: 40,
  times: Array.from({ length: 97 }, (_, i) => i / 48),
  refineStep: 1 / 240,
  loads: upperBody,
  inertial: { gravityMmS2: [0, 0, -9810], staticFriction: 0.6 },
}
if (balanced) {
  for (const key of tracks[0].keys) key.value[2] += rise
  const baseline = await fitBalance({ ...scene, animation }, support)
  tracks[0].interpolation = 'bspline'
  const correction = await fitBalance({ ...scene, animation }, support)
  if (correction.status !== 'corrected') throw Error(correction.status)
  animation = correction.changes.animation
  for (const report of [
    baseline.refinedBefore,
    correction.refinedBefore,
    correction.after,
    correction.refinedAfter,
  ]) {
    console.log(report.sampleCount, report.failures, Math.min(...report.timeline.map((t) => t.marginMm)))
  }
  console.log(
    'peak control shift',
    Math.max(...correction.keyShifts.map((k) => Math.hypot(...k.shiftXY))),
  )
}
const geometry = {
  contacts,
  waypoints: sides.map((side, i) => ({
    object: side + 'Sole',
    time: 2,
    centerMm: [i ? 44 : -44, -170, 5],
  })),
}
const fit = await animateChains(scene, {
  animation,
  chains,
  ...geometry,
  fps: dense ? 240 : 48,
  support: dense ? supportCheck(fullBody, 240) : undefined,
})
if (!fit.passed)
  throw Error(JSON.stringify({ geometry: fit.audit.results, support: fit.support?.firstFailure }))
let chosen
const frame = evaluate({ ...scene, ...fit.changes })
if (optimize) {
  const { hz, ...support } = supportCheck(rotatingLoads(scene.parts), 240)
  const search = await optimizeMotion(frame, {
    candidates: [48, 96, 120, 144, 168, 180, 192, 204, 216, 220, 222, 224, 228, 232, 236, 240],
    trajectory: { objects: Object.keys(scene.parts), hz: 480, toleranceMm: 0.1 },
    geometry: { ...geometry, chains: chains.map((c) => c.parts) },
    support: { ...support, rates },
  })
  console.table(
    search.results.map((r) =>
      r.error
        ? r
        : {
            fps: r.fps,
            size: r.bytes,
            geometry: r.failedGeometry,
            driftMm: r.trajectory.worst.maxErrorMm,
            object: r.trajectory.worst.object,
            failedRates: r.observations.filter((o) => !o.passed).length,
            min: Math.min(...r.observations.map((o) => o.minimumMarginMm)),
          },
    ),
  )
  chosen = search.selected
  if (!chosen) throw Error('No passing bake')
  console.log(chosen)
}
const bytes = await glb(
  frame,
  chosen?.options ?? {
    shot: false,
    motion: { fps: fit.fps },
  },
)
if (chosen) {
  const { createHash } = await import('node:crypto')
  if (
    bytes.length !== chosen.bytes ||
    createHash('sha256').update(bytes).digest('hex') !== chosen.sha256
  )
    throw Error('Selected delivery changed')
}
// Independent vertex-level playback checks including swing height and travel.
const { scene: root, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
const mixer = new AnimationMixer(root)
const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1)
action.clampWhenFinished = true
action.play()
const soles = sides.map((s) => root.getObjectByName(s + 'Sole'))
const peaks = [0, 0]
for (let j = 0; j <= 480; j++) {
  const t = j / 240
  mixer.setTime(t)
  root.updateMatrixWorld(true)
  for (const [i, mesh] of soles.entries()) {
    const box = new Box3().setFromObject(mesh, true)
    const bottom = 1000 * box.min.y
    peaks[i] = Math.max(peaks[i], bottom)
    const held = contacts.some((c) => c.object === mesh.name && t >= c.start && t <= c.end)
    if (bottom < -0.001 || (held && Math.abs(bottom) > 0.001)) throw Error('Floor error at ' + t)
    if (j === 480 && Math.abs((box.min.z + box.max.z) * 500 - 170) > 0.001) throw Error('Missed landing')
  }
}
if (peaks.some((v) => Math.abs(v - 16) > 0.001)) throw Error('Missed lift')
if (balanced && (await fitBalance({ ...scene, ...fit.changes }, support)).status !== 'balanced')
  throw Error('Support failed after IK')
if (balanced) {
  const check = await fitBalance(
    { ...scene, ...fit.changes },
    { ...support, refineStep: undefined, times: Array.from({ length: 479 }, (_, i) => i / 239) },
  )
  if (!check.before.passed) throw Error('Off-grid support failed')
  console.log(
    '239Hz',
    check.before.failures,
    check.before.timeline.map((t) => t.marginMm),
  )
}
const filename = optimize
  ? tall
    ? 'optimized-tall.glb'
    : 'optimized.glb'
  : dense
    ? tall
      ? 'dense-tall.glb'
      : 'dense.glb'
    : tall
      ? 'tall.glb'
      : balanced
        ? 'balanced.glb'
        : 'walk.glb'
writeFileSync(new URL(filename, import.meta.url), bytes)
console.log({ peaks, sourceBakeFps: fit.fps, sourceGeometryPassed: fit.audit.passed })
