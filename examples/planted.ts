// A two-leg weight shift. Legs, boots and soles share two world-space ankle targets.
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { Matrix4, Vector3, Mesh, AnimationMixer, LoopOnce } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { characterSculpt, type CharacterAssembly, type P } from '../src/characters/sculpt.js'
import {
  auditGlbTrajectory,
  optimizeMotion,
  balanceExport,
  retimeAnimation,
  auditGlbSupport,
  evaluate,
  glb,
  openStudio,
  fitContacts,
  motionFrames,
  selfContactSampler,
} from '../src/sdk.js'
import { patch } from '../src/scene.js'
import type { Scene } from '../src/types.js'

const dir = process.argv[2]
if (!dir || !process.env.AGENTIC3D_HOME)
  throw Error('Set a disposable AGENTIC3D_HOME and pass an output directory')
mkdirSync(dir, { recursive: true })
const model: CharacterAssembly = { parts: {}, assets: {}, shapes: {} }
const { parts } = model
function oval(id: string, material: string, position: P, dimensions: P, parent?: string) {
  parts[id] = { shape: 'sphere', material, position, dimensions, parent }
}
const base: P = [0, 0, 210]
oval('body', 'mint', base, [152, 112, 142])
oval('head', 'ivory', [0, -3, 101], [192, 154, 148], 'body')
oval('glass', 'ink', [0, -51, 0], [156, 62, 102], 'head')
oval('button', 'gold', [0, -53, 0], [33, 14, 33], 'body')
const rigs: NonNullable<Scene['rigs']> = {}
for (const side of [-1, 1]) {
  const id = side < 0 ? 'left' : 'right'
  const x = side * 48
  oval(id + 'Eye', 'ice', [side * 31, -80, 5], [15, 9, 32], 'head')
  oval(id + 'Ear', 'gold', [side * 92, 0, 0], [28, 62, 68], 'head')
  oval(id + 'Arm', 'mint', [side * 78, -12, 3], [42, 52, 83], 'body')
  oval(id + 'Hand', 'ivory', [side * 5, -7, -33], [45, 50, 47], id + 'Arm')
  const { sculpt } = characterSculpt(model, { prefix: id })
  // Geometry uses one bind frame with the ankle at the origin. Each mesh
  // is recentered during sculpting, so shift its landmarks by the same amount.
  const leg = sculpt('leg', 'ink', 28, 42, (a, t) => {
    const radius = 14 + 2 * t
    return [radius * Math.cos(a), radius * Math.sin(a), 140 * t]
  })
  const boot = sculpt('boot', 'gold', 28, 16, (a, t) => {
    const size = Math.sqrt(1 - (0.98 * t) ** 2)
    return [36 * size * Math.cos(a), -11 * (1 - t) + 52 * size * Math.sin(a), -34 + 34 * t]
  })
  const sole = sculpt('sole', 'ink', 28, 1, (a, t) => [
    34 * Math.cos(a),
    -11 + 50 * Math.sin(a),
    -44 + 12 * t,
  ])
  for (const name of [leg, boot, sole]) {
    const center = new Vector3(...parts[name].position)
    const local = (z: number, y = 0): P => new Vector3(0, y, z).sub(center).toArray()
    parts[name].parent = 'body'
    parts[name].position = center
      .clone()
      .add(new Vector3(x * 0.75, 0, -179))
      .toArray()
    rigs[name] = {
      root: local(140),
      joint: local(70),
      tip: local(0),
      targetSpace: 'world',
      target: [x, 0, 44],
      tipRotation: [0, 0, 0],
      tipBlend: 34,
      pole: local(70, -150),
      blend: 36,
    }
  }
}
parts.floor = { shape: 'box', position: [0, 0, -10], dimensions: [4000, 4000, 20], material: 'floor' }
parts.wall = { shape: 'box', position: [0, 470, 250], dimensions: [4000, 20, 1400], material: 'floor' }
const frame = evaluate({
  version: 1,
  name: 'Planted',
  generator: 'assembly',
  parameters: {},
  ...model,
  rigs,
  materials: Object.fromEntries(
    Object.entries({
      mint: '#28a59a',
      ivory: '#fff4d5',
      ink: '#14233b',
      gold: '#fe8233',
      ice: '#a0fff3',
      floor: '#b2bfd4',
    }).map(([id, color]) => [id, { kind: 'matte', color, roughness: 0.44 }]),
  ),
  camera: { eye: [490, -1060, 425], target: [0, 0, 184], span: 460 },
  exposure: 0,
  lights: {
    key: {
      position: [-240, -360, 580],
      target: [0, 0, 180],
      size: 340,
      power: 990000,
      color: '#fff1da',
    },
    rim: { position: [200, 240, 480], target: [0, 0, 220], size: 220, power: 950000, color: '#c9eaff' },
    fill: {
      position: [340, -300, 300],
      target: [0, 0, 180],
      size: 240,
      power: 360000,
      color: '#effaff',
    },
  },
  animation: {
    duration: 2,
    loop: true,
    tracks: [
      {
        target: 'parts.head.rotation',
        interpolation: 'smoothstep',
        keys: [
          [0, 0, 0],
          [6, -8, 10],
          [-3, 0, 0],
          [6, 8, -10],
          [0, 0, 0],
        ].map((value, i) => ({ time: [0, 0.38, 1, 1.38, 2][i], value })),
      },
      ...['leftArm', 'rightArm'].map((name, index) => ({
        target: 'parts.' + name + '.rotation',
        interpolation: 'smoothstep',
        keys: [0, 1, 0, -1, 0].map((s, i) => ({
          time: i / 2,
          value: [-28 * Math.abs(s), s * (index ? 10 : 5), 0],
        })),
      })),
      {
        target: 'parts.body.position',
        interpolation: 'smoothstep',
        keys: [base, [-32, 20, 164], base, [32, 20, 164], base].map((value, i) => ({
          time: i / 2,
          value,
        })),
      },
    ],
  },
})
const times = Array.from({ length: 49 }, (_, i) => i / 24)
// Inspect the ankle cap and all 28 rim vertices, including heel and toe.
function anchors(object: string) {
  const [x, y, z] = rigs[object].target
  const pin = (vertex: number, anchorMm: P) => ({
    object,
    vertex,
    anchorMm,
    start: 0,
    end: 2,
    toleranceMm: 0.001,
  })
  if (object.endsWith('_leg')) {
    const mesh = frame.model.objects[object].mesh
    return [pin(frame.model.meshes[mesh].positions.length / 3 - 2, [x, y, z])]
  }
  if (!object.endsWith('_sole')) return []
  return Array.from({ length: 28 }, (_, i) => {
    const a = (2 * Math.PI * i) / 28
    return pin(i, [x + 34 * Math.cos(a), y - 11 + 50 * Math.sin(a), z - 44])
  })
}
const pins = Object.keys(rigs).flatMap(anchors)
function slip(id: string, positions: number[], matrix: Matrix4, exported = false) {
  const point = new Vector3()
  let peak = 0
  for (const { object, vertex, anchorMm } of pins) {
    if (object !== id) continue
    point.fromArray(positions, 3 * vertex).applyMatrix4(matrix)
    if (exported) point.set(point.x, -point.z, point.y).multiplyScalar(1000)
    peak = Math.max(peak, point.distanceTo(new Vector3(...anchorMm)))
  }
  return peak
}
async function measureSlip(scene: Scene) {
  let maxSlipMm = 0
  for await (const f of motionFrames(scene, times)) {
    for (const id of Object.keys(rigs)) {
      const obj = f.model.objects[id]
      const positions = f.model.meshes[obj.mesh].positions
      maxSlipMm = Math.max(maxSlipMm, slip(id, positions, new Matrix4().fromArray(obj.matrix)))
    }
  }
  return maxSlipMm
}
// Walk forward in two alternating stances. Each landing moves the sole 64 mm.
// Illustrative point masses at upper body part centers. No load or
// rotational inertia is inferred for the flexible legs.
const audit = {
  objects: ['left_sole', 'right_sole'],
  planeZ: 0,
  times,
  loads: [
    { object: 'body', kg: 2 },
    { object: 'head', kg: 1 },
    ...['left', 'right'].flatMap((side) => [
      { object: side + 'Arm', kg: 0.2 },
      { object: side + 'Hand', kg: 0.1 },
    ]),
  ],
  inertial: { gravityMmS2: [0, 0, -9810] as P, staticFriction: 0.6 },
}

const stride = structuredClone(frame.scene)
const bodyTrack = stride.animation!.tracks.find((t) => t.target === 'parts.body.position')!
bodyTrack.keys = [0, 1, 2, 3, 4].map((i) => ({
  time: i / 2,
  value: [16 * Math.sin((i * Math.PI) / 2), -16 * i, 196] as P,
}))
bodyTrack.interpolation = 'bspline'
stride.animation!.loop = false
const walkSettings = {
  groups: ['left', 'right'].map((side, i) => {
    const object = side + '_sole'
    const rim = anchors(object).map(({ vertex, anchorMm }) => ({ vertex, anchorMm }))
    return {
      object,
      followers: [side + '_leg', side + '_boot'],
      anchors: rim,
      swings: [
        {
          release: 0.25 + i,
          land: 0.875 + i,
          liftMm: 18,
          anchors: rim.map(({ vertex, anchorMm: [x, y, z] }) => ({
            vertex,
            anchorMm: [x, y - 64, z] as P,
          })),
        },
      ],
    }
  }),
  motion: { fps: 48 },
  hz: 96,
  contactToleranceMm: 0.001,
}
const walking = await fitContacts(evaluate(stride), walkSettings)
writeFileSync(join(dir, 'walk-check.json'), JSON.stringify(walking, null, 2))
if (walking.status !== 'corrected') throw Error('Walking contact fit: ' + walking.status)
const unbalanced = patch(stride, walking.changes)
const { times: _, ...massModel } = audit
const supportChecks = { ...massModel, minContacts: 1, minMargin: 3, rates: [24, 48, 96] }
const balance = await balanceExport(unbalanced, {
  root: 'body',
  maxShiftMm: 45,
  sourceHz: 48,
  refineStep: 1 / 96,
  candidates: [48],
  reservesMm: [3, 6],
  support: supportChecks,
  trajectory: { objects: Object.keys(rigs), hz: 96, toleranceMm: 0.5 },
})
writeFileSync(join(dir, 'walk-balance.json'), JSON.stringify(balance, null, 2))
if (!balance.selected || !balance.changes) throw Error('No stable walking delivery')
const walker = evaluate(patch(unbalanced, balance.changes))
const walkBytes = await glb(walker, balance.selected.options)
const { rates, ...supportInput } = supportChecks
const playback = await auditGlbSupport(walkBytes, {
  ...supportInput,
  hz: 96,
  loadSharing: true,
  review: true,
})
if (!playback.passed || playback.sha256 !== balance.selected.sha256)
  throw Error('Walking delivery does not match balance preview')
for (const row of playback.timeline) {
  const loads = row.normalLoads
  if (!loads || !row.reaction || !row.loadXY) throw Error('Missing reaction split at ' + row.sample)
  const { shearXYN, yawMomentNmm, staticFriction } = row.reaction
  if (
    row.jointFriction !== 'feasible' ||
    row.friction?.status !== 'feasible' ||
    yawMomentNmm == null ||
    staticFriction == null
  )
    throw Error('Missing traction at ' + row.sample)
  let fx = 0,
    fy = 0,
    yaw = 0
  const feet = new Map<string, number>()
  for (const {
    object,
    pointXY: [x, y],
    forceN: [u, v, w],
  } of row.friction.contacts) {
    if (!object || w < 0 || Math.hypot(u, v) > staticFriction * w + 1e-8)
      throw Error('Invalid contact at ' + row.sample)
    feet.set(object, (feet.get(object) ?? 0) + w)
    fx += u
    fy += v
    yaw += (x - row.loadXY[0]) * v - (y - row.loadXY[1]) * u
  }
  if (
    Math.hypot(fx - shearXYN[0], fy - shearXYN[1]) > 1e-6 ||
    Math.abs(yaw - yawMomentNmm) > 1e-5 ||
    loads.some((load) => Math.abs((feet.get(load.object) ?? 0) - load.exampleN) > 1e-8)
  )
    throw Error('Unbalanced traction at ' + row.sample)
  const total = loads.reduce((sum, r) => sum + r.exampleN, 0)
  if (Math.abs(total - row.reaction.normalN) > 1e-8) throw Error('Unbalanced normal force')
  for (const axis of [0, 1]) {
    const moment = loads.reduce((sum, r) => sum + r.exampleN * (r.centerXY?.[axis] ?? 0), 0)
    if (Math.abs(moment - total * row.loadXY[axis]) > 1e-6) throw Error('Unbalanced reaction moment')
  }
}
copyFileSync(playback.review!, join(dir, 'walk-loads.html'))
// Deliberately low example ratings expose the change from two feet to one.
const limited = await auditGlbSupport(walkBytes, {
  ...supportInput,
  hz: 96,
  normalLimitsN: { left_sole: 24, right_sole: 24 },
  review: true,
})
for (const row of limited.timeline) {
  const expected = row.contacts === 1 ? 'overload' : 'conditional'
  if (row.capacityStatus !== expected) throw Error('Unexpected capacity status at ' + row.sample)
}
copyFileSync(limited.review!, join(dir, 'walk-limits.html'))
writeFileSync(join(dir, 'walk-limits.json'), JSON.stringify({ ...limited, review: undefined }, null, 2))
writeFileSync(
  join(dir, 'walk-playback.json'),
  JSON.stringify({ ...playback, review: undefined }, null, 2),
)
console.log({
  attempts: balance.attempts.length,
  singleSupport: playback.timeline.filter((t) => t.contacts === 1).length,
  minimumMargin: Math.min(...playback.timeline.map((t) => t.marginMm ?? -Infinity)),
})
writeFileSync(join(dir, 'walk.json'), JSON.stringify(walker.scene))
writeFileSync(join(dir, 'walk.glb'), walkBytes)

// Inject lateral errors before release and after landing on both legs.
// Repair the four stances together, keeping all interior swing keys.
const slidingWalk = structuredClone(walker.scene)
const hold = { start: 0, end: slidingWalk.animation!.duration }
const expected: number[] = []
for (const { object, followers, swings } of walkSettings.groups) {
  const { release, land } = swings[0]
  const early = release / 2,
    late = (land + hold.end) / 2
  expected.push(early, late)
  for (const name of [object, ...followers]) {
    const track = slidingWalk.animation!.tracks.find((t) => t.target === 'rigs.' + name + '.target')!
    const start = track.keys[0].value as P
    const end = track.keys.at(-1)!.value as P
    track.keys = [
      { time: 0, value: start },
      { time: early, value: [start[0] - 2, start[1], start[2]] },
      ...track.keys,
      { time: late, value: [end[0] + 3, end[1], end[2]] },
      { time: hold.end, value: end },
    ] as { time: number; value: P }[]
  }
}
const holdRepair = await fitContacts(evaluate(slidingWalk), {
  ...walkSettings,
  kinematics: {},
  groups: walkSettings.groups.map((g) => ({ ...g, hold })),
})
writeFileSync(join(dir, 'walk-repair.json'), JSON.stringify(holdRepair, null, 2))
if (
  holdRepair.status !== 'corrected' ||
  holdRepair.repairs?.length !== expected.length ||
  expected.some((t, i) => holdRepair.repairs?.[i].sample !== t)
)
  throw Error('Failed to localize walking slips: ' + holdRepair.status)
const repairedWalk = evaluate(patch(slidingWalk, holdRepair.changes))
const repairedBytes = await glb(repairedWalk, { shot: false, motion: walkSettings.motion })
const rechecked = await auditGlbSupport(repairedBytes, { ...supportInput, hz: 96 })
if (!rechecked.passed || rechecked.sha256 !== holdRepair.after.sha256)
  throw Error('Repaired stance failed playback verification')
if (rechecked.sha256 !== playback.sha256)
  throw Error('The repaired GLB differs from the walk before injecting slips')
writeFileSync(join(dir, 'walk-repaired.glb'), repairedBytes)
console.log({
  slip: holdRepair.before.source.driftMm,
  repaired: holdRepair.after.delivered.driftMm,
  support: rechecked.passed,
})

// Compress the whole walk, then recover a safe duration with poses locked.
const rushed = retimeAnimation(walker.scene, 0.5)
const stancePins = pins
  .filter((p) => p.object.endsWith('_sole'))
  .flatMap((pin) => {
    const offset = pin.object === 'left_sole' ? 0 : 1
    const [x, y, z] = pin.anchorMm
    return [
      { ...pin, end: (0.25 + offset) / 2 },
      { ...pin, start: (0.875 + offset) / 2, end: 1, anchorMm: [x, y - 64, z] as P },
    ]
  })
const timingChecks = {
  sourceHz: 48,
  refineStep: 1 / 96,
  support: supportChecks,
  trajectory: { objects: Object.keys(rigs), hz: 96, toleranceMm: 0.5, pins: stancePins },
}
async function deliverTiming(name: string, result: Awaited<ReturnType<typeof balanceExport>>) {
  writeFileSync(join(dir, name + '-timing.json'), JSON.stringify(result, null, 2))
  if (!result.selected || !result.changes || result.selected.timeScale === 1)
    throw Error('Expected the rushed walk to require retiming')
  const restored = evaluate(patch(rushed, result.changes))
  const bytes = await glb(restored, result.selected.options)
  const report = await auditGlbSupport(bytes, {
    ...supportInput,
    hz: 96,
    loadSharing: true,
    review: true,
  })
  if (!report.passed || report.sha256 !== result.selected.sha256)
    throw Error('Timing preview differs from delivery')
  writeFileSync(join(dir, name + '.glb'), bytes)
  writeFileSync(join(dir, name + '.json'), JSON.stringify(restored.scene))
  copyFileSync(report.review!, join(dir, name + '.html'))
  console.log({ name, recoveredSeconds: result.selected.duration })
}
const recovered = await balanceExport(rushed, {
  ...timingChecks,
  candidates: [48, 64],
  timeScales: [1.5, 2],
})
await deliverTiming('retimed', recovered)
copyFileSync(join(dir, 'retimed-timing.json'), join(dir, 'walk-timing.json'))

// Hold duration, candidate rates, contact pins and tolerances fixed across both strategies.
const comparison = { ...timingChecks, candidates: [64, 96] }
const local = await balanceExport(rushed, {
  ...comparison,
  timeWindow: { failureRadius: 0.125 },
  timeScales: [1.125],
})
await deliverTiming('local', local)
const uniform = await balanceExport(rushed, {
  ...comparison,
  timeScales: [local.selected!.duration / rushed.animation!.duration],
})
writeFileSync(join(dir, 'uniform-timing.json'), JSON.stringify(uniform, null, 2))
console.log({ uniform: uniform.passed, local: local.passed })

// Reconstruct all sole rim positions with an independent glTF player.
const player = await new GLTFLoader().parseAsync(Uint8Array.from(walkBytes).buffer, '')
const walkMixer = new AnimationMixer(player.scene)
const walkAction = walkMixer.clipAction(player.animations[0]).setLoop(LoopOnce, 1)
walkAction.clampWhenFinished = true
walkAction.play()
let stanceError = 0,
  penetration = 0
const peaks = new Map<string, number>()
for (let i = 0; i <= 192; i++) {
  const t = i / 96
  walkMixer.setTime(t)
  player.scene.updateMatrixWorld(true)
  for (const { object, vertex, anchorMm } of pins) {
    if (!object.endsWith('_sole')) continue
    const shoe = player.scene.getObjectByName(object)
    if (!(shoe instanceof Mesh)) throw Error('Missing sole ' + object)
    const v = shoe.getVertexPosition(vertex, new Vector3()).applyMatrix4(shoe.matrixWorld)
    const world = new Vector3(v.x, -v.z, v.y).multiplyScalar(1000)
    const offset = object === 'left_sole' ? 0 : 1
    const key = object + '/' + vertex
    penetration = Math.max(penetration, -world.z)
    peaks.set(key, Math.max(peaks.get(key) ?? 0, world.z))
    if (t > 0.25 + offset && t < 0.875 + offset) continue
    const goal = new Vector3(...anchorMm)
    if (t >= 0.875 + offset) goal.y -= 64
    stanceError = Math.max(stanceError, world.distanceTo(goal))
  }
}
const minimumLift = Math.min(...peaks.values())
if (
  peaks.size !== 56 ||
  stanceError > 0.001 ||
  penetration > 0.001 ||
  Math.abs(minimumLift - 18) > 0.001
)
  throw Error('Walk failed independent playback')
console.log({ stanceError, penetration, minimumLift })

const unconstrained = structuredClone(frame.scene)
for (const rig of Object.values(unconstrained.rigs!)) delete rig.tipRotation
const positionOnlyMm = await measureSlip(unconstrained)
const maxSlipMm = await measureSlip(frame.scene)
if (maxSlipMm > 1e-8 || positionOnlyMm < 1) throw Error('Unexpected sole displacement')
console.log({ positionOnlyMm, maxSlipMm })
const repair = await fitContacts(evaluate(unconstrained), {
  groups: ['left', 'right'].map((side) => ({
    object: side + '_sole',
    followers: [side + '_leg', side + '_boot'],
    anchors: anchors(side + '_sole').map(({ vertex, anchorMm }) => ({ vertex, anchorMm })),
  })),
  motion: { fps: 24 },
  hz: 96,
  contactToleranceMm: 0.001,
})
writeFileSync(join(dir, 'contact-repair.json'), JSON.stringify(repair, null, 2))
if (repair.status !== 'corrected') throw Error('Contact repair failed: ' + repair.status)
console.log({ before: repair.before.source.driftMm, after: repair.after.delivered.driftMm })
writeFileSync(join(dir, 'planted.json'), JSON.stringify(frame.scene))
async function exportChecked(name: string, source: typeof frame) {
  const bytes = await glb(source, { motion: { fps: 24 }, shot: false })
  // Check baked motion between authored samples using a separate glTF player.
  const loaded = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const mixer = new AnimationMixer(loaded.scene)
  mixer.clipAction(loaded.animations[0]).play()
  const limbs = Object.keys(rigs).map((id) => {
    const leg = loaded.scene.getObjectByName(id)
    if (!(leg instanceof Mesh) || !leg.geometry.index) throw Error('Missing indexed leg ' + id)
    const positions = new Array<number>(3 * leg.geometry.attributes.position.count)
    const check = selfContactSampler({ positions, indices: Array.from(leg.geometry.index.array) })
    return { leg, id, check, positions }
  })
  let exportedSlipMm = 0
  for (let i = 0; i <= 192; i++) {
    mixer.setTime(i / 96)
    loaded.scene.updateMatrixWorld()
    for (const { leg, id, check, positions } of limbs) {
      const point = new Vector3()
      for (let v = 0; v < positions.length / 3; v++)
        leg.getVertexPosition(v, point).toArray(positions, 3 * v)
      const contact = check()
      if (contact.pairs || contact.collapsed)
        throw Error('Exported leg contact at ' + i / 96 + ' s on ' + leg.name)
      exportedSlipMm = Math.max(exportedSlipMm, slip(id, positions, leg.matrixWorld, true))
    }
  }
  if (exportedSlipMm > 0.001) throw Error('Exported ankle or sole drift ' + exportedSlipMm)
  const audit = await auditGlbTrajectory(source, bytes, {
    objects: [...new Set(pins.map((p) => p.object))],
    pins,
    hz: 96,
  })
  const rustSlipMm = Math.max(...audit.contacts.map((p) => p.delivered.driftMm))
  if (audit.contacts.some((p) => !p.passed) || Math.abs(rustSlipMm - exportedSlipMm) > 0.00001)
    throw Error('Inconsistent contact playback')
  writeFileSync(join(dir, name + '-contacts.json'), JSON.stringify(audit, null, 2))
  console.log({ name, exportedSlipMm, rustSlipMm })
  writeFileSync(join(dir, name + '.glb'), bytes)
}
// Compare two uniform rates with inserting samples on either side of
// the restart. The 32 mm/s threshold is a fixture-specific review limit.
const loopTrajectory = {
  objects: [...new Set(pins.map((p) => p.object))],
  pins,
  hz: 96,
  kinematics: { loop: { maxGapMm: 0.001, maxVelocityJumpMmS: 32 } },
}
const loopSearch = await optimizeMotion(frame, {
  candidates: [24, 48],
  maxRefinements: 2,
  trajectory: loopTrajectory,
})
if (!loopSearch.selected) throw Error('No acceptable loop')
const loopBytes = await glb(frame, loopSearch.selected.options)
const loopCheck = await auditGlbTrajectory(frame, loopBytes, loopTrajectory)
if (!loopCheck.passed || loopCheck.sha256 !== loopSearch.selected.sha256)
  throw Error('Loop delivery changed')
writeFileSync(join(dir, 'planted-loop.glb'), loopBytes)
writeFileSync(join(dir, 'loop-search.json'), JSON.stringify(loopSearch, null, 2))
await exportChecked('planted', frame)
writeFileSync(
  join(dir, 'sliding.glb'),
  await glb(evaluate(unconstrained), { motion: { fps: 24 }, shot: false }),
)
await exportChecked('repaired', evaluate(patch(unconstrained, repair.changes)))
const studio = openStudio()
try {
  const walkRevision = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Alternating steps',
    scene: walker.scene,
  })
  const { revision } = await studio.call('replace', {
    base: walkRevision.revision,
    label: 'Weight shift',
    scene: frame.scene,
  })
  for (const name of Object.keys(rigs)) {
    const audit = await studio.call('audit_skin', { revision, name, times, selfContact: true })
    if (audit.results[0].selfContact?.failedSamples) throw Error('Contact in ' + name)
    console.log(name, audit.results)
  }
  const support = await studio.call('audit_support', { ...audit, revision, review: true })
  writeFileSync(join(dir, 'support.json'), JSON.stringify({ ...support, review: undefined }, null, 2))
  copyFileSync(support.review!, join(dir, 'support.html'))
  console.log({
    support: support.passed,
    samples: support.sampleCount,
    minimumMarginMm: Math.min(...support.timeline.map((r) => r.marginMm ?? -Infinity)),
  })
  if (!support.passed) throw Error('Support audit failed at ' + support.firstFailure)
  const movies: [string, number][] = [
    ['planted', revision],
    ['walk', walkRevision.revision],
  ]
  let baseRevision = revision
  for (const mode of ['constant', 'keys'] as const) {
    const sway = mode === 'keys'
    const [original, result, reportName] = sway
      ? ['sway', 'centered', 'key-correction']
      : ['offset', 'corrected', 'correction']
    const biased = structuredClone(frame.scene)
    const body = biased.animation!.tracks.find((t) => t.target === 'parts.body.position')!
    for (const key of body.keys) {
      if (!Array.isArray(key.value)) throw Error('Expected position vector')
      if (sway) key.value[1] = key.time === 0.5 ? 48 : key.time === 1.5 ? -65 : 0
      else key.value[1] += 24
    }
    const off = await studio.call('replace', { base: baseRevision, label: original, scene: biased })
    const input = {
      ...audit,
      revision: off.revision,
      root: 'body',
      minMargin: 5,
      maxShiftMm: sway ? 35 : 25,
    }
    if (sway && (await studio.call('balance_motion', input)).status !== 'infeasible')
      throw Error('Expected opposing errors')
    const fit = await studio.call('balance_motion', {
      ...input,
      mode,
      ...(sway && { refineStep: 1 / 240 }),
    })
    if (fit.status !== 'corrected') throw Error(JSON.stringify(fit))
    const corrected = await studio.call('edit', {
      base: fit.revision,
      label: result,
      changes: fit.changes,
    })
    baseRevision = corrected.revision
    const fixed = { ...biased, ...fit.changes }
    const correctedSlipMm = await measureSlip(fixed)
    if (correctedSlipMm > 1e-8) throw Error('Sole drift after correction')
    for (const name of Object.keys(rigs)) {
      const skin = await studio.call('audit_skin', {
        revision: corrected.revision,
        name,
        times,
        selfContact: true,
      })
      if (skin.results[0].selfContact?.failedSamples) throw Error('Contact after correction in ' + name)
    }
    for (const [name, rev] of [
      [original, off.revision],
      [result, corrected.revision],
    ] as const) {
      const report = await studio.call('audit_support', {
        ...audit,
        revision: rev,
        minMargin: 5,
        review: true,
      })
      if (report.passed !== (name === result)) throw Error('Unexpected ' + name + ' support result')
      copyFileSync(report.review!, join(dir, name + '.html'))
      movies.push([name, rev])
      console.log({
        name,
        failures: report.failures,
        margin: Math.min(...report.timeline.map((r) => r.marginMm ?? -Infinity)),
      })
    }
    console.log({
      mode,
      shift: fit.shiftXY ?? fit.keyShifts,
      correctedSlipMm,
      refinedFailures: fit.refinedAfter?.failures,
    })
    writeFileSync(join(dir, reportName + '.json'), JSON.stringify(fit, null, 2))
    await exportChecked(result, evaluate(fixed))
  }
  if (!process.argv.includes('--no-movies'))
    for (const [name, rev] of movies) {
      const movie = await studio.call('movie', {
        revision: rev,
        ...(name === 'walk'
          ? {
              changes: { camera: { eye: [880, -780, 350] as P, target: [0, -30, 188] as P, span: 470 } },
            }
          : name === 'planted'
            ? {}
            : { changes: { camera: { ...frame.scene.camera, eye: [1100, -240, 300] as P } } }),
        width: 512,
        height: 512,
        fps: name === 'walk' ? 32 : 24,
        samples: name === 'walk' ? 48 : 76,
        sampler: 'progressive',
        toneMapping: 'filmic',
        denoise: true,
      })
      copyFileSync(movie.path, join(dir, name + '.mp4'))
    }
} finally {
  studio.close()
}
