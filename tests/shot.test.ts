import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Quaternion, Vector3 } from 'three'
import { NodeIO } from '@gltf-transform/core'
import { KHRLightsPunctual, KHRMaterialsIOR, KHRMaterialsTransmission } from '@gltf-transform/extensions'
import { glb } from '../src/glb.js'
import { evaluate, openStudio, readShot } from '../src/sdk.js'
import ring from '../examples/allegra.json' with { type: 'json' }
import course from '../examples/marble-run.json' with { type: 'json' }
const validator = createRequire(import.meta.url)('gltf-validator')
const io = new NodeIO().registerExtensions([
  KHRLightsPunctual,
  KHRMaterialsIOR,
  KHRMaterialsTransmission,
])
const world = ([x, y, z]: number[]) => new Vector3(x, z, -y).multiplyScalar(0.001)

test('third-party GLB reader sees the authored frame and panel proxies in metres', async () => {
  const scene = {
    ...ring,
    environment: { yaw: 35, strength: 0.4 },
    lights: { ...ring.lights, key: { ...ring.lights.key, target: [1, 2, 3], height: 9, roll: 40 } },
  }
  for (const eye of [ring.camera.eye, [0, 0, 30]]) {
    const frame = evaluate({ ...scene, camera: { ...scene.camera, eye } })
    const bytes = await glb(frame, { aspect: 16 / 9 })
    const { issues } = await validator.validateBytes(bytes)
    assert.equal(issues.messages.length, 0, JSON.stringify(issues.messages.slice(0, 3)))
    const root = (await io.readBinary(bytes)).getRoot()
    const [camera] = root.listCameras()
    assert.equal(camera.getType(), 'orthographic')
    assert.equal(camera.getYMag(), 0.0095)
    assert.equal(camera.getXMag(), 0.0095 * (16 / 9))
    const nodes = root.listNodes()
    assert.equal(nodes.filter((n) => n.getExtension('KHR_lights_punctual')).length, 4)
    for (const node of nodes) {
      const light = node.getExtension('KHR_lights_punctual')
      if (!node.getCamera() && !light) continue
      const l = frame.scene.lights[node.getName()]
      const position = world(light ? l.position : eye)
      const target = world(light ? (l.target ?? [0, 0, 0]) : scene.camera.target)
      assert.ok(new Vector3(...node.getWorldTranslation()).distanceTo(position) < 1e-10)
      const forward = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...node.getWorldRotation()))
      assert.ok(forward.distanceTo(target.sub(position).normalize()) < 1e-10)
    }
    const shot = readShot(bytes)
    assert.deepEqual(shot.lights, scene.lights)
    assert.deepEqual(shot.environment, scene.environment)
    assert.deepEqual(shot.camera, frame.scene.camera)
    assert.equal(shot.exposure, scene.exposure)
  }
})

test('geometry-only GLB shares vertex buffers across finishes and rejects missing or malformed shots', async () => {
  const frame = evaluate(course)
  const bytes = await glb(frame, { shot: false })
  const root = (await io.readBinary(bytes)).getRoot()
  assert.equal(root.listCameras().length, 0)
  assert.equal(root.listAccessors().length, Object.keys(frame.model.meshes).length * 3)
  assert.throws(() => readShot(bytes), /lacks/)
  assert.throws(() => readShot(bytes.subarray(0, 30)), /header/)
  const unlit = await glb(evaluate({ ...ring, lights: {} }))
  assert.deepEqual(readShot(unlit).lights, {})
  assert.equal((await validator.validateBytes(unlit)).issues.numErrors, 0)
})

test('shot preview is read-only and transfer preserves target geometry and revision checks', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const before = await studio.call('inspect', {})
  const encoded = (await glb(evaluate(course))).toString('base64')
  const preview = await studio.call('import_shot', { glb: encoded })
  assert.equal(preview.shot.aspect, 4 / 3)
  assert.deepEqual(await studio.call('inspect', {}), before)
  const args = { glb: encoded, commit: { base: before.revision, label: 'Stage transfer' } }
  await studio.call('import_shot', args)
  await assert.rejects(studio.call('import_shot', args), /conflict/)
  const after = await studio.call('inspect', {})
  assert.deepEqual(after.scene.lights, course.lights)
  assert.equal(after.scene.generator, before.scene.generator)
  assert.equal(after.scene.exposure, course.exposure)
  await assert.rejects(studio.call('export', { renderId: 'unknown' }), /Unknown render/)
})

test(
  'export a temporary look at the rendered aspect ratio',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const before = await studio.call('inspect', {})
    await studio.call('render', {
      label: 'Portrait',
      width: 96,
      height: 128,
      samples: 2,
      changes: { exposure: -1 },
    })
    const saved = (await studio.call('renders', {})).at(-1)!
    const out = await studio.call('export', { renderId: saved.id })
    const shot = readShot(readFileSync(out.asset))
    assert.equal(shot.aspect, 0.75)
    assert.equal(shot.exposure, -1)
    assert.equal(JSON.parse(readFileSync(out.manifest, 'utf8')).renderId, saved.id)
    assert.deepEqual(await studio.call('inspect', {}), before)
  },
)

test('portrait fitting scales the rig at constant radiance and encloses all projected vertices', async () => {
  const { fitShot, sceneShot } = await import('../src/shot.js')
  const { panels, basis } = await import('../src/optics.js')
  const { Matrix4 } = await import('three')
  const source = evaluate(ring).scene
  const { model } = evaluate({ ...ring, parameters: {} })
  const shot = fitShot(sceneShot(source, 0.75), model, 0.82)
  const { eye, target, span } = shot.camera
  const { right, up, forward } = basis(eye, target)
  const old = panels(source),
    scaled = panels({ ...source, lights: shot.lights })
  for (const [i, l] of scaled.entries()) {
    assert.ok(Math.abs(l.radiance.r - old[i].radiance.r) < 1e-10)
    assert.ok(l.rotation.angleTo(old[i].rotation) < 1e-6)
  }
  let peak = 0
  for (const obj of Object.values(model.objects)) {
    const { positions } = model.meshes[obj.mesh]
    const transform = new Matrix4().fromArray(obj.matrix)
    for (let i = 0; i < positions.length; i += 3) {
      const p = new Vector3().fromArray(positions, i).applyMatrix4(transform)
      assert.ok(
        p
          .clone()
          .sub(new Vector3(...eye))
          .dot(forward) > 0,
      )
      p.sub(new Vector3(...target))
      peak = Math.max(
        peak,
        (Math.abs(p.dot(right)) * 2) / (span * 0.75),
        (Math.abs(p.dot(up)) * 2) / span,
      )
    }
  }
  assert.ok(Math.abs(peak - 0.82) < 1e-8)
})
