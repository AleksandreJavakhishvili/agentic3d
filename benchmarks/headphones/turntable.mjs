// Independent playback check for the untextured, single-primitive product exports.
import assert from 'node:assert/strict'
import { Box3, Vector3, Matrix4, AnimationMixer, LoopOnce } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

async function load(bytes) {
  const asset = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const doc = asset.parser.json
  assert.equal(doc.scenes.length, 1)
  assert.ok(!doc.cameras?.length && !doc.extensionsUsed?.includes('KHR_lights_punctual'))
  const meshes = []
  asset.scene.traverse((node) => {
    if (node.isMesh) meshes.push(node)
  })
  assert.ok(meshes.length)
  asset.scene.updateMatrixWorld(true)
  return { asset, doc, meshes }
}

export async function verifyTurntable(source, output, duration = 4) {
  const base = await load(source)
  const { asset, doc, meshes } = await load(output)
  assert.equal(meshes.length, base.meshes.length)
  assert.equal(doc.nodes.length, base.doc.nodes.length + 1)
  assert.deepEqual(doc.materials, base.doc.materials)
  assert.equal(asset.animations.length, 1)
  const [clip] = asset.animations
  assert.equal(clip.duration, duration)
  assert.equal(clip.tracks.length, 1)
  assert.equal(doc.animations[0].channels[0].target.path, 'rotation')
  for (const [i, node] of meshes.entries()) {
    const old = base.meshes[i]
    assert.equal(node.name, old.name)
    assert.equal(node.material.name, old.material.name)
    assert.deepEqual(node.geometry.index.array, old.geometry.index.array)
    assert.deepEqual(
      Object.keys(node.geometry.attributes).sort(),
      Object.keys(old.geometry.attributes).sort(),
    )
    for (const [name, a] of Object.entries(node.geometry.attributes))
      assert.deepEqual(a.array, old.geometry.attributes[name].array)
  }
  const center = new Box3().setFromObject(base.asset.scene, true).getCenter(new Vector3())
  const mixer = new AnimationMixer(asset.scene)
  const action = mixer.clipAction(clip).setLoop(LoopOnce, 1)
  action.clampWhenFinished = true
  action.play()
  const errors = [0, 0]
  for (let step = 0; step <= 96; step++) {
    mixer.setTime((duration * step) / 96)
    asset.scene.updateMatrixWorld(true)
    for (const [k, sign] of [1, -1].entries()) {
      const turn = new Matrix4()
        .makeTranslation(center)
        .multiply(new Matrix4().makeRotationY((sign * step * Math.PI) / 48))
        .multiply(new Matrix4().makeTranslation(center.clone().negate()))
      for (const [i, node] of meshes.entries()) {
        const expected = new Matrix4().multiplyMatrices(turn, base.meshes[i].matrixWorld)
        expected.elements.forEach((v, j) => {
          errors[k] = Math.max(errors[k], Math.abs(v - node.matrixWorld.elements[j]))
        })
      }
    }
  }
  assert.ok(Math.min(...errors) < 1e-6, 'Turntable transform mismatch ' + errors)
  return {
    instances: meshes.length,
    samples: 97,
    seconds: duration,
    maxMatrixError: Math.min(...errors),
  }
}
