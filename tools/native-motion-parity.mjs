// Compare the standalone player with the full host, then play the delivered
// GLB in Three.js independently of both exporters.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import validator from 'gltf-validator'
import { AnimationMixer, Matrix4, LoopOnce } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { evaluate } from '../src/scene.ts'
import { sampleScene } from '../src/animation.ts'

const home = mkdtempSync(join(tmpdir(), 'native-animation-'))
const bin = 'native-agent/target/release/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
const run = (tool, args = {}) =>
  JSON.parse(
    execFileSync(bin, [tool, '-'], {
      input: JSON.stringify(args),
      env: { ...process.env, AGENTIC3D_HOME: home, PATH: '' },
    }),
  )
const root = new Matrix4().makeRotationX(-Math.PI / 2).scale({ x: 0.001, y: 0.001, z: 0.001 })
async function load(args, asset = run('export_glb', args).asset) {
  const bytes = readFileSync(asset)
  const { issues } = await validator.validateBytes(bytes)
  assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages.slice(0, 3)))
  return new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
}
function compare(actual, expected, path = '') {
  if (typeof expected === 'number') {
    assert(Math.abs(actual - expected) < 1e-10, path + ' ' + actual + ' != ' + expected)
  } else if (expected && typeof expected === 'object') {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), path)
    for (const [key, val] of Object.entries(expected)) compare(actual[key], val, path + '.' + key)
  } else assert.equal(actual, expected, path)
}
let worst = 0
function pose(gltf, scene, t) {
  gltf.scene.updateMatrixWorld(true)
  for (const [name, object] of Object.entries(evaluate(scene).model.objects)) {
    const expected = root.clone().multiply(new Matrix4().fromArray(object.matrix))
    const actual = gltf.scene.getObjectByName(name).matrixWorld
    const err = Math.max(...actual.elements.map((x, i) => Math.abs(x - expected.elements[i])))
    assert(err < 0.00001, name + ' at ' + t + ' error ' + err)
    worst = Math.max(worst, err)
  }
}
try {
  const scene = JSON.parse(readFileSync('examples/animation.json'))
  const { revision } = run('replace', { label: 'Motion', base: 1, scene })
  const shipped = await load({}, 'native-agent/vane.glb')
  const player = new AnimationMixer(shipped.scene)
  player.clipAction(shipped.animations[0]).play()
  for (const t of [0.25, 1, 2, 3.5]) {
    player.setTime(t)
    pose(shipped, sampleScene(scene, t), t)
  }
  const child = {
    shape: 'sphere',
    material: 'slate',
    parent: 'vane',
    position: [6, 0, 0],
    dimensions: [1, 2, 3],
  }
  const clip = structuredClone(scene.animation)
  clip.duration = 5
  clip.loop = false
  clip.timing = { sourceDuration: 4, delays: [{ start: 1, end: 3, extra: 1 }] }
  clip.tracks[0].interpolation = 'smootherstep'
  clip.tracks[1].interpolation = 'bspline'
  clip.tracks[2].interpolation = 'smoothstep'
  clip.tracks[3].interpolation = 'step'
  clip.tracks.push(
    {
      target: 'parts.tip.rotation',
      keys: [
        { time: 0, value: [0, 0, 350] },
        { time: 4, value: [0, 0, 10] },
      ],
    },
    {
      target: 'parts.tip.position',
      interpolation: 'step',
      keys: [
        { time: 0, value: [6, 0, 0] },
        { time: 2, value: [7, 0, 0] },
      ],
    },
  )
  for (const changes of [{}, { parts: { tip: child }, animation: clip }]) {
    const source = evaluate({ ...scene, ...changes, parts: { ...scene.parts, ...changes.parts } }).scene
    const duration = source.animation.duration
    const rest = await load({ changes })
    assert.equal(rest.animations.length, 0)
    pose(rest, source, 'rest')
    const still = await load({ changes, time: 1.375 })
    assert.equal(still.animations.length, 0)
    pose(still, sampleScene(source, 1.375), 'still')
    const gltf = await load({ changes, motion: { fps: 120 } })
    assert.equal(gltf.animations.length, 1)
    assert.equal(gltf.animations[0].duration, duration)
    const mixer = new AnimationMixer(gltf.scene)
    const action = mixer.clipAction(gltf.animations[0]).setLoop(LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
    for (const t of [0, 0.123, 1, 1.375, 2, 2.49999, 2.5, 2.50001, 3.99, duration, duration + 1]) {
      const expected = sampleScene(source, t)
      compare(run('sample', { time: t, changes }), expected)
      if (t >= duration) continue
      mixer.setTime(t)
      pose(gltf, expected, t)
    }
    for (let i = 0; i < 200; i++) {
      const t = (i * duration) / 200
      mixer.setTime(t)
      pose(gltf, sampleScene(source, t), t)
    }
  }
  assert.equal(run('inspect').revision, revision)
  console.log('Max absolute world matrix component difference', worst)
} finally {
  rmSync(home, { recursive: true, force: true })
}
