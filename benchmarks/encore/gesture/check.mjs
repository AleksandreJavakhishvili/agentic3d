import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { AnimationMixer, Box3, LoopOnce, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import validator from 'gltf-validator'
import { pairedPlayer } from '../../paired-player.mjs'
const file = (s) => fileURLToPath(new URL(s, import.meta.url))
const labels = ['Agentic3D', 'Blender']
const paths = ['../repeat/agentic3d', ...labels.map((s) => s.toLowerCase())]
const data = paths.map((s) => readFileSync(file(s + '/result.glb')))
data.push(readFileSync(file('matched.glb')))
function metals(bytes) {
  const doc = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)))
  return new Map(doc.materials.map((m) => [m.name, m.pbrMetallicRoughness?.metallicFactor ?? 1]))
}
const baseline = metals(data[0])
async function load(bytes) {
  const factors = metals(bytes)
  const changedMetallicFactors = [...baseline]
    .filter(([name, value]) => !factors.has(name) || Math.abs(factors.get(name) - value) > 1e-5)
    .map(([name]) => name)

  const { issues } = await validator.validateBytes(bytes)
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  assert.equal(animations.length, 1)
  const [clip] = animations
  assert.equal(clip.duration, 2)
  const mixer = new AnimationMixer(scene)
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1).play()
  action.clampWhenFinished = true
  const meshes = new Map()
  scene.traverse((o) => {
    if (o.isMesh) meshes.set(o.name, o)
  })
  const tip = meshes.get('tip')
  tip.geometry.computeBoundingBox()
  const center = tip.geometry.boundingBox.getCenter(new Vector3())
  const heights = [],
    frames = []
  for (let i = 0; i <= 480; i++) {
    mixer.setTime(i / 240)
    scene.updateMatrixWorld(true)
    heights.push(center.clone().applyMatrix4(tip.matrixWorld).y * 1000)
    if (i % 4 === 0)
      frames.push(new Map(Array.from(meshes, ([key, m]) => [key, new Box3().setFromObject(m, true)])))
  }
  const span = (a) => Math.max(...a) - Math.min(...a)
  const first = span(heights.slice(0, 241)),
    second = span(heights.slice(240))
  return {
    frames,
    stats: {
      changedMetallicFactors,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      errors: issues.numErrors,
      warnings: issues.numWarnings,
      meshes: meshes.size,
      first,
      second,
      ratio: second / first,
      rotationSamples: clip.tracks
        .filter((t) => /armR.*quaternion/.test(t.name))
        .map((t) => t.times.length),
    },
  }
}
const [source, ...edits] = await Promise.all(data.map(load))
const results = { source: source.stats }
const allowed = new Set(
  'armR sleeveR cordR9 cordR21 elbowR hingeR inlayR forearmR cuffR laceR handR grip pommel guard baton tip thumbR digit0 digit1 digit2'.split(
    ' ',
  ),
)
const distance = (a, b) => 1000 * Math.max(a.min.distanceTo(b.min), a.max.distanceTo(b.max))
for (const [index, { frames, stats }] of edits.entries()) {
  let firstMaxMm = 0,
    otherMaxMm = 0,
    loopMaxMm = 0
  for (const [i, frame] of frames.entries()) {
    assert.equal(frame.size, source.frames[i].size)
    for (const [key, expected] of source.frames[i]) {
      assert(frame.has(key), key)
      const d = distance(expected, frame.get(key))
      if (i <= 60 || i === 120) firstMaxMm = Math.max(firstMaxMm, d)
      if (!allowed.has(key)) otherMaxMm = Math.max(otherMaxMm, d)
      if (i === 120) loopMaxMm = Math.max(loopMaxMm, distance(frame.get(key), frames[0].get(key)))
    }
  }
  results[labels[index] ?? 'matched'] = { ...stats, firstMaxMm, otherMaxMm, loopMaxMm }
}
for (const row of Object.values(results).slice(1)) {
  assert.equal(row.errors, 0)
  assert(Math.abs(row.ratio - 0.54) <= 0.015)
  assert(Math.max(row.firstMaxMm, row.otherMaxMm, row.loopMaxMm) < 0.001)
}
assert.deepEqual(results.matched.changedMetallicFactors, [])
console.log(results)
writeFileSync(file('scores.json'), JSON.stringify(results, null, 2) + '\n')
if (!process.argv.includes('--no-movie'))
  await pairedPlayer({
    labels,
    data: [data[3], data[2]].map((b) => b.toString('base64')),
    half: 0.17,
    center: 0.107,
    still: 32,
    preview: file('preview.png'),
    movie: file('playback.mp4'),
  })
