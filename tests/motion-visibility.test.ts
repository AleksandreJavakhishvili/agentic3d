import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import { auditGlbVisibility, evaluate, glb, openStudio } from '../src/sdk.js'
import scene from '../examples/animation.json' with { type: 'json' }

const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
const camera = {
  eye: [0, -20, 0] as [number, number, number],
  target: [0, 0, 0] as [number, number, number],
  span: 16,
}
const box = { shape: 'box', dimensions: [4, 1, 4], material: 'copper' }
const model = {
  ...scene,
  camera,
  parts: { signal: { ...box, position: [0, 0, 0] }, screen: { ...box, position: [-4, -3, 0] } },
  animation: {
    duration: 1,
    loop: false,
    tracks: [
      {
        target: 'parts.screen.position',
        interpolation: 'linear',
        keys: [
          { time: 0, value: [-4, -3, 0] },
          { time: 1, value: [4, -3, 0] },
        ],
      },
    ],
  },
}
const options = { subjects: ['signal'], width: 16, height: 16, hz: 4, timeline: true, minFraction: 0.75 }
const motion = { fps: 4 }
test('nearest occluders, coverage and candidate ranking agree across runtimes', async () => {
  const data = await glb(evaluate(model), { motion, shot: false })
  const checks = {
    ...options,
    cameras: [camera, { ...camera, eye: [0, 20, 0] as [number, number, number] }],
  }
  const result = await auditGlbVisibility(data, checks)
  assert.deepEqual(await auditGlbVisibility(data, checks, wasm), result)
  assert.equal(result.bestIndex, 1)
  const [front, back] = result.results
  assert.ok(back.passed && result.passed)
  assert.equal(front.failures, 3)
  assert.equal(front.firstFailure!.time, 0.25)
  assert.deepEqual(
    front.timeline!.map((t) => t.visible),
    [16, 8, 0, 8, 16],
  )
  assert.deepEqual(
    front.timeline!.map((t) => t.projected),
    [16, 16, 16, 16, 16],
  )
  assert.deepEqual(front.mostObscured.blockers, [{ object: 'screen', pixels: 16 }])
  const union = await auditGlbVisibility(data, { ...checks, subjects: ['signal', 'screen'] })
  assert.deepEqual(
    union.results[0].timeline!.map((t) => t.visible),
    [32, 24, 16, 24, 32],
  )
  assert.equal(union.results[0].mostObscured.fraction, 1)
  await assert.rejects(auditGlbVisibility(data, { ...checks, subjects: ['absent'] }), /Missing subject/)
  await assert.rejects(
    auditGlbVisibility(data, { ...options, cameras: [{ ...camera, eye: camera.target }] }),
    /coincide/,
  )
})
test('camera path distinguishes clipping from occlusion and leaves revision unchanged', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const moving = {
    ...model,
    camera: { ...camera, aperture: 1 },
    animation: {
      ...model.animation,
      tracks: [
        ...model.animation.tracks,
        ...['eye', 'target'].map((field) => ({
          target: 'camera.' + field,
          interpolation: 'linear',
          keys: [
            { time: 0, value: [0, field === 'eye' ? -20 : 0, 0] },
            { time: 1, value: [10, field === 'eye' ? -20 : 0, 0] },
          ],
        })),
      ],
    },
  }
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'slide',
    scene: JSON.parse(JSON.stringify(moving)),
  })
  const report = await studio.call('audit_motion_visibility', {
    revision,
    motion,
    shot: false,
    ...options,
  })
  assert.equal(report.passed, false)
  const timeline = report.results[0].timeline!
  assert.equal(timeline[2].clipped, false)
  assert.equal(timeline[2].visible, 0)
  assert.equal(timeline[3].clipped, true)
  assert.equal(timeline[4].projected, 0)
  assert.deepEqual(timeline[4].blockers, [])
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test('export and visibility audit share the delivery profile without changing mesh buffers', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'delivery',
    scene: JSON.parse(JSON.stringify(model)),
  })
  const interchange = { clipName: 'Slide', metalFactor: 0.68, namedMeshes: ['signal', 'screen'] }
  const args = { revision, motion, shot: false, interchange }
  const audit = await studio.call('audit_motion_visibility', { ...args, ...options })
  const delivery = await studio.call('export', args)
  const manifest = JSON.parse(readFileSync(delivery.manifest, 'utf8'))
  assert.equal(audit.sha256, manifest.sha256['model.glb'])
  assert.deepEqual(manifest.interchange, interchange)
  const bytes = readFileSync(delivery.asset)
  const reopened = evaluate(JSON.parse(readFileSync(delivery.project, 'utf8')))
  assert.deepEqual(reopened.scene.interchange, interchange)
  assert.deepEqual(await glb(reopened, { motion, shot: false }), bytes)
  const original = await studio.call('export', { revision, motion, shot: false })
  assert.equal(JSON.parse(readFileSync(original.project, 'utf8')).interchange, undefined)
  const doc = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
  assert.equal(doc.animations[0].name, 'Slide')
  assert.equal(doc.materials[0].pbrMetallicRoughness.metallicFactor, 0.68)
  for (const name of interchange.namedMeshes) {
    const node = doc.nodes.find((n: { name: string }) => n.name === name)
    assert.equal(doc.meshes[node.mesh].name, name)
  }
  assert.deepEqual(doc.meshes[0].primitives, doc.meshes[1].primitives)
  const frame = evaluate(model)
  await assert.rejects(glb(frame, { interchange }), /requires an animation/)
  await assert.rejects(
    glb(frame, { interchange: { namedMeshes: ['ghost'] } }),
    /Missing exported object/,
  )
  await assert.rejects(glb(frame, { interchange: { metalFactor: 2 } }))
})

test('saved interchange survives revision, partial overrides and static product selection', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const interchange = { clipName: 'Slide', namedMeshes: ['signal', 'screen'], metalFactor: 0.68 }
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Source',
    scene: JSON.parse(JSON.stringify(model)),
  })
  const { revision } = await studio.call('edit', {
    base,
    label: 'Set delivery',
    changes: { interchange },
  })
  const settings = { revision, shot: false, motion, interchange: { metalFactor: 0 } }
  const audit = await studio.call('audit_motion_visibility', { ...settings, ...options })
  const delivery = await studio.call('export', settings)
  const manifest = JSON.parse(readFileSync(delivery.manifest, 'utf8'))
  assert.deepEqual(manifest.interchange, { ...interchange, metalFactor: 0 })
  assert.equal(manifest.sha256['model.glb'], audit.sha256)
  const subset = await studio.call('export', { revision, product: { include: ['signal'] } })
  assert.deepEqual(JSON.parse(readFileSync(subset.manifest, 'utf8')).interchange, {
    namedMeshes: ['signal'],
    metalFactor: 0.68,
  })
  const saved = evaluate(JSON.parse(readFileSync(subset.project, 'utf8')))
  assert.deepEqual(saved.scene.interchange, interchange)
  await assert.rejects(
    glb(saved, { product: { include: ['signal'] }, interchange: { namedMeshes: ['screen'] } }),
    /Missing exported object/,
  )
  await assert.rejects(
    studio.call('edit', {
      base: revision,
      label: 'Bad',
      changes: { interchange: { namedMeshes: ['ghost'] } },
    }),
    /Missing exported object/,
  )
  const cleared = await studio.call('edit', {
    base: revision,
    label: 'Clear',
    changes: { interchange: null },
  })
  const reset = await studio.call('export', { revision: cleared.revision, shot: false, motion })
  assert.deepEqual(readFileSync(reset.asset), await glb(evaluate(model), { shot: false, motion }))
})
