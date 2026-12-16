import './isolated.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Vector3, Matrix4 } from 'three'
import { rigidWasmFile } from '../src/portable/files.js'
import { evaluate, skinSampler, glb, motionFrames } from '../src/sdk.js'
import { frameSampler } from '../src/scene.js'
import { auditSkin } from '../src/characters/audit.js'
import { skinAuditSampler } from '../src/characters/skin.js'
import mesh from '../examples/mesh.json' with { type: 'json' }
import { KHRLightsPunctual } from '@gltf-transform/extensions'
import { NodeIO } from '@gltf-transform/core'

const target = [4, -2.5, -3]
const input = {
  ...mesh,
  parts: {
    front: { ...mesh.parts.front, parent: 'back', position: [0, 0, 0] },
    back: { ...mesh.parts.back, position: [0, 0, 0], rotation: [0, 0, 0] },
  },
  rigs: {
    front: {
      root: [-7, -2.5, -3],
      joint: [0, -2.5, -3],
      tip: [7, -2.5, -3],
      target,
      targetSpace: 'world',
      pole: [0, -6, 0],
      blend: 1,
    },
  },
  animation: {
    duration: 1,
    tracks: [
      {
        target: 'parts.back.position',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 1, value: [2, 0, 1] },
        ],
      },
      {
        target: 'parts.back.rotation',
        keys: [
          { time: 0, value: [0, 0, 0] },
          { time: 1, value: [0, 0, 35] },
        ],
      },
    ],
  },
}
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
test('world targets pin the actual mesh tip through parent motion and random seeks', async () => {
  const rest = evaluate(input)
  const sample = frameSampler(rest)
  const rig = rest.scene.rigs!.front
  const source = rest.model.meshes['asset-wedge'].positions
  const web = skinSampler(source, [14, 5, 6], wasm)
  const measure = skinAuditSampler(source, [14, 5, 6], wasm)
  assert.throws(() => web(rig), /matrix/)
  for (const t of [0, 1, 0.25, 0.5, 0.125, 1]) {
    const f = sample(t)
    const m = f.model.objects.front.matrix
    const actual = f.model.meshes['rig-front'].positions
    assert.deepEqual(actual, web(rig, m))
    const tip = new Vector3().fromArray(actual, 3).applyMatrix4(new Matrix4().fromArray(m))
    assert.ok(tip.distanceTo(new Vector3(...target)) < 1e-10)
    const audit = await auditSkin(rest, { name: 'front', times: [t] })
    assert.ok(Math.abs(audit.results[0].minimum - measure(rig, m).minimum) < 1e-10)
  }
  const doc = await new NodeIO()
    .registerExtensions([KHRLightsPunctual])
    .readBinary(await glb(rest, { motion: { fps: 4 } }))
  const part = doc
    .getRoot()
    .listNodes()
    .find((n) => n.getName() === 'front')!
  const prim = part.getMesh()!.listPrimitives()[0]
  assert.equal(prim.listTargets().length, 4)
  const base = prim.getAttribute('POSITION')!.getElement(1, [])
  for (const [i, morph] of prim.listTargets().entries()) {
    const delta = morph.getAttribute('POSITION')!.getElement(1, [])
    const f = sample((i + 1) / 4)
    const v = new Vector3().fromArray(base).add(new Vector3().fromArray(delta))
    assert.ok(
      v
        .applyMatrix4(new Matrix4().fromArray(f.model.objects.front.matrix))
        .distanceTo(new Vector3(...target)) < 1e-5,
    )
  }
})

test('the audit and playback both reject unreachable planted targets', async () => {
  const scene = structuredClone(input)
  scene.animation.tracks[0].keys[1].value = [40, 0, 0]
  const frame = evaluate(scene)
  await assert.rejects(
    () => auditSkin(frame, { name: 'front', times: [0, 1] }),
    /at 1 s: Target outside/,
  )
  assert.throws(() => frameSampler(frame)(1), /outside reachable/)
})

test('a world target uses the simulated parent pose', async () => {
  const frame = evaluate({
    ...input,
    rigs: { front: { ...input.rigs.front, root: [-13, -2.5, -3], joint: [-6, -2.5, -3], blend: 5 } },
    animation: undefined,
    physics: {
      backend: 'native',
      gravity: [0, 0, -2],
      dt: 1 / 60,
      bodies: { back: { type: 'dynamic', shape: 'box', mass: 1 } },
    },
  })
  const measure = skinAuditSampler(frame.model.meshes['asset-wedge'].positions, [14, 5, 6], wasm)
  const minima: number[] = []
  for await (const f of motionFrames(frame.scene, [0, 1])) {
    minima.push(measure(frame.scene.rigs!.front, f.model.objects.front.matrix).minimum)
    const tip = new Vector3()
      .fromArray(f.model.meshes['rig-front'].positions, 3)
      .applyMatrix4(new Matrix4().fromArray(f.model.objects.front.matrix))
    assert.ok(tip.distanceTo(new Vector3(...target)) < 1e-9)
  }
  assert.notEqual(minima[0], minima[1])
  const final = await auditSkin(frame, { name: 'front', times: [1] })
  assert.equal(final.results[0].minimum, minima[1])
  const audit = await auditSkin(frame, { name: 'front', times: [1, 0] })
  assert.equal(audit.results[0].minimum, Math.min(...minima))
})

test('one target track transfers across different limb proportions without length scaling', () => {
  for (const [upper, lower] of [
    [5, 9],
    [7, 7],
    [9, 5],
  ]) {
    const scene = structuredClone(input)
    scene.rigs.front.joint[0] = upper - 7
    scene.animation.tracks.push({
      target: 'rigs.front.target',
      keys: [
        { time: 0, value: target },
        { time: 1, value: [2, -1, -2] },
      ],
    })
    const rest = evaluate(scene)
    const sample = frameSampler(rest)
    for (let i = 0; i <= 24; i++) {
      const f = sample(i / 24)
      const r = f.scene.rigs!.front
      const points = skinSampler(
        [...r.root, ...r.joint, ...r.tip],
        [1, 1, 1],
        wasm,
      )(r, f.model.objects.front.matrix)
      const [root, joint, tip] = [0, 3, 6].map((j) => new Vector3().fromArray(points, j))
      assert.ok(Math.abs(root.distanceTo(joint) - upper) < 1e-10)
      assert.ok(Math.abs(joint.distanceTo(tip) - lower) < 1e-10)
      tip.applyMatrix4(
        new Matrix4().fromArray(f.model.objects.front.matrix).scale(new Vector3(1 / 14, 1 / 5, 1 / 6)),
      )
      assert.ok(tip.distanceTo(new Vector3(...r.target)) < 1e-10)
    }
  }
})
