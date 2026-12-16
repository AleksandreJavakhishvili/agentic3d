// Run from studio with node --import tsx benchmarks/pip/turn.mjs OUTPUT
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { AnimationMixer, LoopOnce, Matrix4, Quaternion, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import {
  playbackTime,
  openStudio,
  evaluate,
  bindParts,
  balanceExport,
  optimizeMotion,
  auditGlbSupport,
  auditGlbGaps,
  glb,
} from '../../src/sdk.js'
import { patch } from '../../src/scene.js'

const dir = process.argv[2]
if (!dir || !process.env.AGENTIC3D_HOME)
  throw Error('Set a scratch AGENTIC3D_HOME and pass an output folder')
mkdirSync(dir, { recursive: true })
const save = (name, value) => writeFileSync(join(dir, name), JSON.stringify(value, null, 2))
const original = JSON.parse(readFileSync(new URL('round3/agentic3d/scene.json', import.meta.url)))
const parent = 'head_67'
const children = Object.keys(original.parts).filter((id) => Number(id.split('_').at(-1)) > 67)
const binding = bindParts(evaluate(original), { parent, children })
const scene = patch(original, binding.changes)
const planeZ = 3.75
const objects = ['leftPad', 'rightPad']
for (const [index, id] of objects.entries()) {
  const boot = scene.parts[index ? 'boot_19' : 'boot_14']
  // The original rounded boots overlap the porcelain by 0.25 mm.
  boot.position[2] = planeZ + boot.dimensions[2] / 2 + 0.12
  scene.parts[id] = {
    shape: 'cylinder',
    position: [boot.position[0], boot.position[1], planeZ + 0.65],
    dimensions: [9, 10, 1.3],
    material: boot.material,
  }
}
const duration = 1.5
scene.animation = {
  duration,
  loop: false,
  tracks: [
    {
      target: 'parts.head_67.rotation',
      interpolation: 'smootherstep',
      keys: [
        [0, 0, 0],
        [0.375, -4, -8],
        [0.475, 3, 38],
        [0.85, 1, 32],
        [1.5, 0, 0],
      ].map(([time, pitch, yaw]) => ({ time, value: [pitch, 0, yaw] })),
    },
  ],
}
// A uniform ellipsoid for the moving head. Treat the remaining mass as
// fixed at the torso center, with the hat included in the head mass.
const kg = 0.06
const [xx, yy, zz] = scene.parts[parent].dimensions.map((d) => (kg * d * d) / 20)
const support = {
  objects,
  planeZ,
  minMargin: 1,
  minContacts: 2,
  rates: [48, 96, 120],
  inertial: { gravityMmS2: [0, 0, -9810], staticFriction: 0.35 },
  loads: [
    { object: parent, kg, inertiaKgMm2: [yy + zz, 0, 0, 0, xx + zz, 0, 0, 0, xx + yy] },
    { object: 'coat_23', kg: 0.04 },
  ],
}
// Check every distinct pad vertex on the contact plane, including the
// rim shared by side and cap triangles. Indices refer to the source mesh.
const { model } = evaluate(scene)
const pins = objects.flatMap((object) => {
  const { mesh } = model.objects[object]
  const p = model.meshes[mesh].positions
  const bottom = new Map()
  for (let i = 0; i < p.length; i += 3) {
    if (p[i + 2] === -0.5) bottom.set([p[i], p[i + 1]].map((x) => Math.round(x * 1e7)).join(','), i / 3)
  }
  if (bottom.size < 3) throw Error('No support face on ' + object)
  return [...bottom.values()].map((vertex) => ({
    object,
    vertex,
    start: 0,
    end: duration,
    toleranceMm: 0.001,
  }))
})
const trajectory = {
  objects: [...objects, parent, 'buttonNose_105', 'ear_68', 'ear_86', 'crown_114'],
  hz: 180,
  toleranceMm: 0.15,
  pins,
}
// Require separation only for surfaces that should never meet. The
// collar, hat and other intended connections are outside this gate.
const clearances = (moving, obstacles) =>
  moving.flatMap((first) => obstacles.map((second) => ({ first, second, min: 0.1 })))
const gaps = {
  continuous: true,
  hz: 96,
  pairs: [
    ...clearances(
      ['head_67', 'whiskerFan_90', 'whiskerFan_91', 'whiskerFan_92', 'cheek_93', 'ear_86'],
      ['brush_11', 'brush_12'],
    ),
    ...clearances(
      ['head_67', 'cheek_75', 'cheek_93', 'muzzle_104'],
      ['envelope_44', 'mitten_57', 'mitten_63'],
    ),
  ],
}
const checks = { gaps, sourceHz: 96, refineStep: 1 / 192, support, trajectory, candidates: [96, 120] }
const local = await balanceExport(scene, {
  ...checks,
  timeWindow: { failureRadius: 0.125 },
  timeScales: [1.125, 1.25, 1.5, 2],
})
save('local-search.json', local)
console.log(
  local.attempts.map((a) => [a.duration, a.firstFailure, a.reasons, a.results?.map((r) => r.passed)]),
)
if (!local.selected?.timeWindow || !local.changes) throw Error('Expected a localized correction')
const scale = local.selected.duration / duration
const uniform = await balanceExport(scene, { ...checks, timeScales: [scale] })
save('uniform-search.json', uniform)
const final = evaluate(patch(scene, local.changes))
if (process.argv.includes('--refine')) {
  const search = await optimizeMotion(final, {
    candidates: [64, 80, 96],
    maxRefinements: 4,
    gaps,
    support,
    trajectory: { ...trajectory, pins: local.selected.pins },
  })
  const attempts = search.results.map((r) => ({
    fps: r.fps,
    extraTimes: r.extraTimes ?? [],
    bytes: r.bytes,
    sha256: r.sha256,
    maxErrorMm: r.trajectory?.worst.maxErrorMm,
    gaps: r.gaps?.passed,
    contacts: r.trajectory?.firstFailedPin === null,
    support: r.observations?.every((o) => o.passed),
    passed: r.passed,
    error: r.error,
  }))
  save('refinement.json', { attempts, selected: search.selected })
  console.log(attempts)
  if (!search.selected) throw Error('No passing bake')
  const refined = await glb(final, search.selected.options)
  if ((await auditGlbGaps(refined, gaps)).sha256 !== search.selected.sha256)
    throw Error('Refined export differs from audited candidate')
  writeFileSync(join(dir, 'refined.glb'), refined)
}
const bytes = await glb(final, local.selected.options)
writeFileSync(join(dir, 'turn.glb'), bytes)
writeFileSync(join(dir, 'turn.json'), JSON.stringify(final.scene))
const clearance = await auditGlbGaps(bytes, gaps)
if (!clearance.passed || clearance.sha256 !== local.selected.sha256)
  throw Error('Playback clearance regression')
save('clearance.json', clearance)
const closest = clearance.results.map((r) => r.closest).sort((a, b) => a.distance - b.distance)[0]
const { rates, ...gate } = support
const observations = []
for (const hz of rates) {
  const audit = await auditGlbSupport(bytes, { ...gate, hz, loadSharing: true, review: hz === 96 })
  if (!audit.passed || audit.sha256 !== local.selected.sha256) throw Error('Invalid delivery at ' + hz)
  if (audit.review) copyFileSync(audit.review, join(dir, 'forces.html'))
  observations.push({
    hz: audit.hz,
    samples: audit.sampleCount,
    minMarginMm: Math.min(...audit.timeline.map((t) => t.marginMm)),
  })
}

// Check all head attachments in an independent GLB player, including
// interpolated frames. Work in metres here, convert displacement to mm.
const player = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
const mixer = new AnimationMixer(player.scene)
const action = mixer.clipAction(player.animations[0]).setLoop(LoopOnce, 1)
action.clampWhenFinished = true
action.play()
const node = (name) => {
  const obj = player.scene.getObjectByName(name)
  if (!obj) throw Error('Missing ' + name)
  return obj
}
const head = node(parent)
const attachments = children.map(node)
function transform(obj) {
  return new Matrix4().compose(
    obj.getWorldPosition(new Vector3()),
    obj.getWorldQuaternion(new Quaternion()),
    new Vector3(1, 1, 1),
  )
}
let headStart,
  relative,
  maxDriftMm = 0,
  maxAngleRad = 0,
  turnRad = 0
const samples = 1 + Math.ceil(local.selected.duration * 240)
for (let i = 0; i < samples; i++) {
  mixer.setTime((local.selected.duration * i) / (samples - 1))
  player.scene.updateMatrixWorld(true)
  const q = head.getWorldQuaternion(new Quaternion())
  headStart ??= q
  turnRad = Math.max(turnRad, q.angleTo(headStart))
  const inv = transform(head).invert()
  const poses = attachments.map((child) => transform(child).premultiply(inv))
  relative ??= poses.map((m) => m.clone())
  for (const [k, m] of poses.entries()) {
    const delta = m.premultiply(relative[k].clone().invert())
    maxDriftMm = Math.max(maxDriftMm, 1000 * new Vector3().setFromMatrixPosition(delta).length())
    maxAngleRad = Math.max(
      maxAngleRad,
      new Quaternion().setFromRotationMatrix(delta).angleTo(new Quaternion()),
    )
  }
}
if (maxDriftMm > 0.001 || maxAngleRad > 1e-5 || turnRad < 0.6)
  throw Error('Playback attachment regression')
const report = {
  restDriftMm: binding.driftMm,
  attachmentCount: children.length,
  contactPins: pins.length,
  boundedPairs: clearance.continuous.results.filter((r) => r.status === 'clear').length,
  intervalEvaluations: clearance.continuous.results.reduce((n, r) => n + r.evaluations, 0),
  gapMeasurements: clearance.samples.length * gaps.pairs.length,
  closest,
  samples,
  maxDriftMm,
  maxAngleRad,
  turnRad,
  uniform: uniform.passed,
  local: local.passed,
  duration: local.selected.duration,
  observations,
  sha256: local.selected.sha256,
}
console.log(report)
save('report.json', report)
const movieRequested = process.argv.includes('--movie')
const proofRequested = process.argv.includes('--lean')
if (movieRequested || proofRequested) {
  const studio = openStudio()
  try {
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Pip turns',
      scene: final.scene,
    })
    if (proofRequested) {
      const failed = local.attempts[0].firstFailure
      const evidence = []
      for (const [label, t] of [
        ['original', failed],
        ['corrected', playbackTime(final.scene.animation, failed)],
      ]) {
        const result = await studio.call('audit_support', {
          revision,
          ...gate,
          loadSharing: true,
          ...(label === 'original' && { changes: { animation: scene.animation } }),
          inertial: { ...gate.inertial, checkFriction: true },
          times: [t - 1 / checks.sourceHz, t, t + 1 / checks.sourceHz],
        })
        const proof = result.frictionProof
        if (
          proof?.status !== 'verified' ||
          proof.jointSamples?.[0] !== t ||
          result.passed !== (label === 'corrected')
        )
          throw Error(label + ' proof failed: ' + JSON.stringify(proof))
        copyFileSync(proof.proof, join(dir, label + '.lean'))
        copyFileSync(proof.observations, join(dir, label + '-proof.json'))
        evidence.push({
          label,
          t,
          passed: result.passed,
          failures: result.timeline[0].failures,
          sha256: proof.sha256,
          leanSha256: proof.leanSha256,
        })
      }
      save('evidence.json', evidence)
    }
    if (movieRequested) {
      const movie = await studio.call('movie', {
        revision,
        width: 512,
        height: 512,
        fps: 32,
        samples: 48,
        sampler: 'progressive',
        toneMapping: 'filmic',
        denoise: true,
      })
      copyFileSync(movie.path, join(dir, 'turn.mp4'))
    }
  } finally {
    await studio.close()
  }
}
