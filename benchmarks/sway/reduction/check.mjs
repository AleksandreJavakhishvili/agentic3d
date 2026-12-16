import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { AnimationMixer, LoopOnce, Vector3, Box3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { score } from '../score.mjs'
import { pairedPlayer } from '../../paired-player.mjs'
const file = (s) => fileURLToPath(new URL(s, import.meta.url))
const rest = [0, 0, 200]
const poses = [rest, [-30, 12, 158], rest, [21, 8.4, 170.6], rest]
async function sample(bytes) {
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const mixer = new AnimationMixer(scene)
  const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1).play()
  action.clampWhenFinished = true
  const meshes = []
  scene.traverse((o) => {
    if (o.isMesh) meshes.push(o)
  })
  return Array.from({ length: 49 }, (_, i) => {
    mixer.setTime(i / 24)
    scene.updateMatrixWorld(true)
    const bounds = new Map(meshes.map((m) => [m.name, new Box3().setFromObject(m, true)]))
    const eyes = bounds
      .get('rightEye')
      .getCenter(new Vector3())
      .sub(bounds.get('leftEye').getCenter(new Vector3()))
      .normalize()
    return { eyes, bounds, body: bounds.get('body').getCenter(new Vector3()).multiplyScalar(1000) }
  })
}
const doc = (b) => JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)))
const original = readFileSync(file('../agentic3d/result.glb'))
const source = await sample(original)
const results = {}
const labels = ['Agentic3D', 'Blender']
const data = []
for (const name of [...labels, 'Integrated']) {
  const path = file(name === 'Integrated' ? 'integrated.glb' : name.toLowerCase() + '/result.glb')
  const result = await score(path, poses)
  const bytes = readFileSync(path)
  assert.deepEqual(doc(bytes).materials, doc(original).materials)
  const frames = await sample(bytes)
  let bodyMaxMm = 0,
    firstBoundsMm = 0
  for (const [i, { bounds, body }] of frames.entries()) {
    assert(frames[i].eyes.distanceTo(source[i].eyes) < 1e-5)
    const expected = source[0].body.clone().lerp(source[i].body, i <= 24 ? 1 : 0.7)
    bodyMaxMm = Math.max(bodyMaxMm, body.distanceTo(expected))
    if (i <= 24)
      for (const [key, b] of source[i].bounds) {
        const box = bounds.get(key)
        firstBoundsMm = Math.max(
          firstBoundsMm,
          1000 * b.min.distanceTo(box.min),
          1000 * b.max.distanceTo(box.max),
        )
      }
  }
  results[name] = { ...result, bodyMaxMm, firstBoundsMm }
  console.log(name, bodyMaxMm, firstBoundsMm, result.linkGapMm, result.plantDriftMm)
  assert(
    bodyMaxMm < 0.1 &&
      firstBoundsMm < 0.1 &&
      result.linkGapMm <= 0.5 &&
      result.plantDriftMm < 0.001 &&
      result.loopVertexMm < 0.001 &&
      result.yawTargetDeg < 0.01 &&
      result.bodyAttachmentMm < 0.1 &&
      result.faceAttachmentMm < 0.1 &&
      result.backwardKneeMm < 0.01,
  )
  if (name !== 'Integrated') data.push(bytes.toString('base64'))
}
writeFileSync(file('scores.json'), JSON.stringify(results, null, 2) + '\n')
if (!process.argv.includes('--no-movie'))
  await pairedPlayer({
    data,
    labels,
    still: 36,
    preview: file('preview.png'),
    movie: file('playback.mp4'),
  })
