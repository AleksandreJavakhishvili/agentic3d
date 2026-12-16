// From studio: AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/sway/reduction/agentic3d/generate.ts
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { AnimationMixer, Euler, LoopOnce, Quaternion, Vector3 as V } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { evaluate, glb, motionFrames } from '../../../../src/sdk.ts'

const file = (name: string) => new URL(name, import.meta.url)
const original = JSON.parse(readFileSync(file('../../agentic3d/result.json'), 'utf8'))
const scene = structuredClone(original)
const keys = (name: string) => scene.animation.tracks.find((t) => t.target === 'parts.' + name).keys
const sides = ['left', 'right']
const rest = new V(...scene.parts.body.position)
const z = new V(0, 0, 1)
for (let i = 25; i <= 48; i++) {
  const key = keys('body.position')[i]
  const body = rest.clone().lerp(new V(...key.value), 0.7)
  key.value = body.toArray()
  for (const side of sides) {
    const hip = new V(...scene.parts[side + 'Hip'].position).add(body)
    const ankle = new V(...scene.parts[side + 'Ankle'].position)
    const axis = hip.clone().sub(ankle)
    const height = Math.sqrt(Math.max(0, 3600 - axis.lengthSq() / 4))
    const forward = new V(0, -1, 0).projectOnPlane(axis.normalize()).normalize()
    const knee = ankle.clone().lerp(hip, 0.5).addScaledVector(forward, height)
    keys(side + 'Knee.position')[i].value = knee.toArray()
    function link(name: string, low: V, high: V) {
      const q = new Quaternion().setFromUnitVectors(z, high.clone().sub(low).normalize())
      const e = new Euler().setFromQuaternion(q, 'XYZ')
      keys(side + name + '.position')[i].value = low.clone().lerp(high, 0.5).toArray()
      keys(side + name + '.rotation')[i].value = [e.x, e.y, e.z].map((x) => (x * 180) / Math.PI)
    }
    link('Shin', ankle, knee)
    link('Thigh', knee, hip)
  }
}
writeFileSync(file('result.json'), JSON.stringify(scene, null, 2) + '\n')
writeFileSync(file('result.glb'), await glb(evaluate(scene), { motion: { fps: 24 } }))

// Replay the serialized asset in source coordinates (mm, Z up).
const bytes = readFileSync(file('result.glb'))
const asset = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
assert.equal(asset.animations.length, 1)
const [clip] = asset.animations
assert.equal(clip.duration, 2)
for (const track of clip.tracks) {
  assert.equal(track.times.length, 49)
  track.times.forEach((t, i) => assert.equal(t, Math.fround(i / 24)))
}
const root = asset.scene.children[0]
root.scale.setScalar(1)
root.quaternion.identity()
const mixer = new AnimationMixer(asset.scene)
const action = mixer.clipAction(clip).setLoop(LoopOnce, 1)
action.clampWhenFinished = true
action.play()
const node = (name: string) => root.getObjectByName(name)!
const pos = (name: string) => node(name).getWorldPosition(new V())
const rotation = (name: string) => node(name).getWorldQuaternion(new Quaternion())
const times = Array.from({ length: 49 }, (_, i) => i / 24)
let frame = 0,
  bodyError = 0,
  gap = 0,
  keyGap = 0,
  angle = 0
const previous = new Map<string, Quaternion>()
for await (const source of motionFrames(evaluate(original).scene, times)) {
  const t = Math.fround(frame / 24)
  mixer.setTime(t)
  const expected = rest
    .clone()
    .lerp(new V(...original.animation.tracks[0].keys[frame].value), frame <= 24 ? 1 : 0.7)
  bodyError = Math.max(bodyError, pos('body').distanceTo(expected))
  if (frame === 36) console.log('1.5s', pos('body').toArray())
  for (const [name, obj] of Object.entries(source.model.objects)) {
    const actual = node(name)
    actual.updateWorldMatrix(true, false)
    if (frame > 24 && frame < 48 && /Knee|Thigh|Shin/.test(name)) continue
    const delta = /Boot|Sole|Ankle/.test(name)
      ? new V()
      : expected.clone().sub(new V(...original.animation.tracks[0].keys[frame].value))
    const matrix = [...obj.matrix]
    delta.toArray().forEach((v, j) => (matrix[12 + j] += v))
    matrix.forEach((v, j) =>
      assert(Math.abs(actual.matrixWorld.elements[j] - v) < 0.001, name + ' frame ' + frame),
    )
  }
  for (let j = 0; j < (frame === 48 ? 1 : 32); j++) {
    mixer.setTime(t + (j ? ((Math.fround((frame + 1) / 24) - t) * j) / 32 : 0))
    for (const side of sides) {
      const knee = pos(side + 'Knee')
      assert(knee.y <= 0.0001)
      for (const [link, low, high] of [
        ['Shin', 'Ankle', 'Knee'],
        ['Thigh', 'Knee', 'Hip'],
      ]) {
        const name = side + link
        const q = rotation(name).normalize()
        const dir = z.clone().applyQuaternion(q)
        const d = Math.max(
          pos(name)
            .addScaledVector(dir, -30)
            .distanceTo(pos(side + low)),
          pos(name)
            .addScaledVector(dir, 30)
            .distanceTo(pos(side + high)),
        )
        gap = Math.max(gap, d)
        if (!j) {
          keyGap = Math.max(keyGap, d)
          if (frame) angle = Math.max(angle, q.angleTo(previous.get(name)!))
          previous.set(name, q)
        }
      }
    }
  }
  frame++
}
// Linear centers and joints, slerped link axis. Chord error is bounded
// by max second derivative / 8 over a normalized key interval.
const bound = keyGap + (30 * angle ** 2) / 8
console.log({ frame, bodyError, keyGap, gap, bound })
assert(frame === 49 && bodyError <= 0.1 && gap <= 0.5 && bound <= 0.5)
