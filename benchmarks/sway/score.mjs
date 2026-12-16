// Measure the delivered files, including glTF interpolation between author samples.
import { readFileSync, writeFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { rigidPlayback } from '../rigid-playback.mjs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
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
export async function score(path, keys = original, fps = 24, timeScale = 1) {
  const hz = fps * 10
  const duration = 2 * timeScale
  const steps = duration * hz
  const data = readFileSync(path)
  const { meshes, pose, animations, issues } = await rigidPlayback(data, parts, fps, duration)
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
  for (let i = 0; i <= steps; i++) {
    pose(i / hz)
    const body = center('body')
    const head = center('head')
    const eyeLine = center('rightEye').sub(center('leftEye'))
    const yaw = Math.atan2(eyeLine.y, eyeLine.x)
    if (i % (steps / 4) === 0) {
      const index = i / (steps / 4)
      peak('bodyTargetMm', body.distanceTo(new Vector3(...keys[index])))
      peak('yawTargetDeg', Math.abs((yaw * 180) / Math.PI - [0, -20, 0, 20, 0][index]))
    }
    for (const [id, m] of Object.entries(meshes)) {
      if (i === steps) peak('loopVertexMm', m.drift())
      const part = parts[id]
      const rest = new Vector3(...part.position)
      if (i === 0 || i === steps) peak('restCenterMm', m.center().distanceTo(rest))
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
  stats.sampleCount = steps + 1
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
