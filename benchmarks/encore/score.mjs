// Independent consumer measurements. Never use author-supplied key coordinates.
import { readFileSync, writeFileSync } from 'node:fs'
import { AnimationMixer, LoopOnce, Vector3, Box3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import validator from 'gltf-validator'
import { createHash } from 'node:crypto'
import { auditGlbMotion } from '../../src/playback-audit.ts'

const hz = 96
const file = (s) => new URL(s, import.meta.url)
const shoes = ['shoe_L', 'shoe_R']
async function score(path) {
  const bytes = readFileSync(file(path + '/result.glb'))
  const { issues } = await validator.validateBytes(bytes)
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const clip = animations[0]
  if (animations.length !== 1 || clip.duration !== 2)
    throw Error(path + ' expected one two-second animation')
  const mixer = new AnimationMixer(scene)
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1)
  action.clampWhenFinished = true
  action.play()
  const meshes = []
  scene.traverse((o) => {
    if (o.isMesh) meshes.push(o)
  })
  const named = (name) => {
    const node = scene.getObjectByName(name)
    if (!node) throw Error('Missing ' + name)
    const primitives = node.isMesh ? [node] : node.children.filter((m) => m.isMesh)
    if (!primitives.length || primitives.some((m) => m.isSkinnedMesh || m.morphTargetInfluences))
      throw Error('Expected rigid mesh ' + name)
    const vertices = primitives.flatMap((m) =>
      Array.from({ length: m.geometry.attributes.position.count }, (_, i) =>
        m.getVertexPosition(i, new Vector3()),
      ),
    )
    return {
      matrixWorld: node.matrixWorld,
      geometry: { attributes: { position: { count: vertices.length } } },
      getVertexPosition: (i, v) => v.copy(vertices[i]),
    }
  }
  const baton = named('baton')
  const feet = shoes.map(named)
  const v = new Vector3()
  const points = (m) =>
    Array.from({ length: m.geometry.attributes.position.count }, (_, i) =>
      m.getVertexPosition(i, new Vector3()).applyMatrix4(m.matrixWorld).multiplyScalar(1000),
    )
  const seek = (t) => {
    action.paused = false
    mixer.setTime(t)
    scene.updateMatrixWorld(true)
  }
  seek(0)
  const bounds = new Box3().setFromObject(scene, true)
  const anchors = feet.map(points)
  const rest = points(baton)
  const travel = rest.map(() => 0)
  const matrices = []
  let drift = 0,
    ground = 0
  if (baton.isSkinnedMesh || baton.morphTargetInfluences) throw Error('Expected rigid baton')
  const previous = rest.map((p) => p.clone())
  for (let i = 0; i <= 2 * hz; i++) {
    seek(i / hz)
    matrices.push(baton.matrixWorld.clone())
    feet.forEach((m, j) => {
      let min = Infinity
      anchors[j].forEach((p, k) => {
        m.getVertexPosition(k, v).applyMatrix4(m.matrixWorld).multiplyScalar(1000)
        drift = Math.max(drift, p.distanceTo(v))
        min = Math.min(min, v.y)
      })
      ground = Math.max(ground, Math.abs(min))
    })
    previous.forEach((p, k) => {
      baton.getVertexPosition(k, v).applyMatrix4(baton.matrixWorld).multiplyScalar(1000)
      travel[k] += p.distanceTo(v)
      p.copy(v)
    })
  }
  // Fixed physical vertex with greatest total distance, across both beats.
  const tip = travel.reduce((k, d, i) => (d > travel[k] ? i : k), 0)
  const base = rest.reduce(
    (k, v, i) => (v.distanceTo(rest[tip]) > rest[k].distanceTo(rest[tip]) ? i : k),
    0,
  )
  const ys = matrices.map((m) => baton.getVertexPosition(tip, v).applyMatrix4(m).y * 1000)
  const swing = (start) => {
    const samples = ys.slice(start, start + hz + 1)
    return Math.max(...samples) - Math.min(...samples)
  }
  const excursions = [swing(0), swing(hz)]
  const ratio = excursions[1] / excursions[0]
  const snapshots = [0, 1 / hz, 2 - 1 / hz, 2 - Number.EPSILON, 2].map((t) => {
    seek(t)
    return meshes.map(points)
  })
  let gap = 0,
    jump = 0
  const incoming = new Vector3()
  snapshots[0].forEach((group, j) =>
    group.forEach((p, k) => {
      const [first, out, before, last, end] = snapshots.map((s) => s[j][k])
      gap = Math.max(gap, p.distanceTo(last), p.distanceTo(end))
      jump = Math.max(
        jump,
        v.subVectors(out, first).sub(incoming.subVectors(last, before)).length() * hz,
      )
    }),
  )
  let audit
  try {
    audit = await auditGlbMotion(bytes, {
      projections: [0.48, 0.24, 0, -0.24, -0.48, -0.72].map((x) => ({
        object: 'baton',
        vertices: [tip, base],
        view: [x, -1.1, 0.42 - 0.107],
        minMm: 0,
      })),
      contacts: shoes.map((object) => ({ object, start: 0, end: 2, ground: true })),
      loop: ['baton', ...shoes],
      excursions: [0, 1].map((start) => ({
        object: 'baton',
        axis: 'z',
        vertex: tip,
        start,
        end: start + 1,
        minMm: 0,
        maxMm: 300,
      })),
      toleranceMm: 0.1,
    })
  } catch (e) {
    audit = { error: e.message }
  }
  return {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    errors: issues.numErrors,
    warnings: issues.numWarnings,
    meshes: meshes.length,
    heightMm: bounds.getSize(v).y * 1000,
    shoeDriftMm: drift,
    shoeGroundErrorMm: ground,
    loopGapMm: gap,
    velocityJumpMmS: jump,
    tipVertex: tip,
    excursionsMm: excursions,
    ratio,
    revisionAmplitudeMet: path.endsWith('-edit') ? ratio >= 0.4 && ratio <= 0.7 : undefined,
    audit,
  }
}
const scores = {}
for (const name of ['agentic3d', 'blender', 'agentic3d-edit', 'blender-edit'])
  scores[name] = await score(name)
writeFileSync(file('scores.json'), JSON.stringify(scores, null, 2) + '\n')
