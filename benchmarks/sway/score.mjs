// Measure the delivered files, including glTF interpolation between author samples.
import { readFileSync, writeFileSync } from 'node:fs'
import { AnimationMixer, LoopOnce, Vector3, Box3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import validator from 'gltf-validator'
const file = (path) => new URL(path, import.meta.url)
const parts = JSON.parse(readFileSync(file('agentic3d/start.json'))).parts
const original = [
  [0, 0, 200],
  [-30, 12, 158],
  [0, 0, 200],
  [30, 12, 158],
  [0, 0, 200],
]
export const revisionTargets = [original[0], [-36, 12, 146], original[2], [24, 12, 170], original[4]]
const up = new Vector3(0, 0, 1)
function position(v) {
  return new Vector3(v.x, -v.z, v.y).multiplyScalar(1000)
}
function inspect(scene, name) {
  const mesh = scene.getObjectByName(name)
  if (!mesh?.isMesh || mesh.isSkinnedMesh || mesh.morphTargetInfluences?.length)
    throw Error('Expected rigid mesh ' + name)
  const g = mesh.geometry
  g.computeBoundingBox()
  const box = g.boundingBox
  const center = box.getCenter(new Vector3())
  const size = box
    .getSize(new Vector3())
    .multiply(mesh.getWorldScale(new Vector3()))
    .multiplyScalar(1000)
  const axis = size.toArray().indexOf(Math.max(...size.toArray()))
  const a = center.clone().setComponent(axis, box.min.getComponent(axis))
  const b = center.clone().setComponent(axis, box.max.getComponent(axis))
  const points = []
  const attr = g.attributes.position
  for (let i = 0; i < attr.count; i++) points.push(new Vector3().fromBufferAttribute(attr, i))
  const world = (v) => position(v.clone().applyMatrix4(mesh.matrixWorld))
  const rest = points.map(world)
  return {
    center: () => world(center),
    tips: () => [world(a), world(b)],
    size: () =>
      box
        .getSize(new Vector3())
        .multiply(mesh.getWorldScale(new Vector3()))
        .multiplyScalar(1000)
        .toArray()
        .sort((a, b) => a - b),
    bounds: new Box3().setFromPoints(rest),
    drift: () => points.reduce((m, v, i) => Math.max(m, rest[i].distanceTo(world(v))), 0),
  }
}
export async function score(path, keys = original, fps = 24) {
  const hz = fps * 10
  const data = readFileSync(path)
  const { issues } = await validator.validateBytes(data)
  if (issues.numErrors) throw Error(JSON.stringify(issues.messages.slice(0, 3)))
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '')
  if (animations.length !== 1) throw Error('Expected one clip, got ' + animations.length)
  for (const track of animations[0].tracks) {
    if (track.times.length !== 2 * fps + 1 || track.times.some((v, i) => Math.abs(v - i / fps) > 1e-6))
      throw Error('Expected two seconds sampled at ' + fps + ' fps on ' + track.name)
  }
  const mixer = new AnimationMixer(scene)
  const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1)
  action.clampWhenFinished = true
  action.play()
  const pose = (t) => {
    mixer.setTime(t)
    scene.updateMatrixWorld(true)
  }
  pose(0)
  const meshes = Object.fromEntries(Object.keys(parts).map((k) => [k, inspect(scene, k)]))
  const center = (k) => meshes[k].center()
  const stats = {
    tracks: animations[0].tracks.length,
    validationWarnings: issues.numWarnings,
    durationS: animations[0].duration,
    bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
  }
  const peak = (key, value) => {
    if (!Number.isFinite(value)) throw Error(key)
    stats[key] = Math.max(stats[key] ?? 0, value)
  }
  const knees = { left: [], right: [] }
  const contactFailures = new Set()
  for (let i = 0; i <= 2 * hz; i++) {
    pose(i / hz)
    const body = center('body')
    const head = center('head')
    const eyeLine = center('rightEye').sub(center('leftEye'))
    const yaw = Math.atan2(eyeLine.y, eyeLine.x)
    if (i % (hz / 2) === 0) {
      const index = i / (hz / 2)
      peak('bodyTargetMm', body.distanceTo(new Vector3(...keys[index])))
      peak('yawTargetDeg', Math.abs((yaw * 180) / Math.PI - [0, -20, 0, 20, 0][index]))
    }
    for (const [id, m] of Object.entries(meshes)) {
      if (i === 2 * hz) peak('loopVertexMm', m.drift())
      const part = parts[id]
      const rest = new Vector3(...part.position)
      if (i === 0 || i === 2 * hz) peak('restCenterMm', m.center().distanceTo(rest))
      if (i === 0)
        peak('restBoundsMm', m.bounds.getSize(new Vector3()).distanceTo(new Vector3(...part.dimensions)))
      const size = m.size()
      const dims = [...part.dimensions].sort((a, b) => a - b)
      peak('sizeMm', Math.max(...dims.map((d, k) => Math.abs(d - size[k]))))
      if (/Boot|Sole|Ankle/.test(id)) peak('plantDriftMm', m.drift())
      if (/Hip|Hand|Arm|button|head/.test(id))
        peak('bodyAttachmentMm', m.center().distanceTo(rest.sub(new Vector3(...keys[0])).add(body)))
      if (/Ear|Eye|glass/.test(id))
        peak(
          'faceAttachmentMm',
          m.center().distanceTo(
            rest
              .sub(new Vector3(...parts.head.position))
              .applyAxisAngle(up, yaw)
              .add(head),
          ),
        )
    }
    for (const side of ['left', 'right']) {
      const knee = center(side + 'Knee')
      const hip = center(side + 'Hip'),
        ankle = center(side + 'Ankle')
      peak('backwardKneeMm', Math.max(0, knee.y - (hip.y + ankle.y) / 2))
      const history = knees[side]
      history.push(knee)
      if (i) peak('kneeSpeedMmS', knee.distanceTo(history[i - 1]) * hz)
      for (const [name, a, b] of [
        ['Thigh', hip, knee],
        ['Shin', knee, ankle],
      ]) {
        const [p, q] = meshes[side + name].tips()
        const gap = Math.min(
          Math.max(p.distanceTo(a), q.distanceTo(b)),
          Math.max(p.distanceTo(b), q.distanceTo(a)),
        )
        peak('linkGapMm', gap)
        if (i % 10 === 0) peak('bakedGapMm', gap)
        if (gap > 0.5) contactFailures.add(i)
      }
    }
  }
  stats.failedContactSamples = contactFailures.size
  stats.sampleCount = 2 * hz + 1
  return stats
}
if (process.argv[1] === fileURLToPath(file('score.mjs'))) {
  const revision = process.argv.includes('--revision')
  const prefix = revision ? 'revision/' : ''
  const targets = revision ? revisionTargets : original
  const results = {}
  for (const id of ['agentic3d', 'blender'])
    results[id] = await score(file(prefix + id + '/result.glb'), targets)
  console.table(
    Object.entries(results).map(
      ([engine, { bodyTargetMm, linkGapMm, plantDriftMm, faceAttachmentMm, loopVertexMm }]) => ({
        engine,
        bodyTargetMm,
        linkGapMm,
        plantDriftMm,
        faceAttachmentMm,
        loopVertexMm,
      }),
    ),
  )
  writeFileSync(file(prefix + 'scores.json'), JSON.stringify(results, null, 2) + '\n')
}
