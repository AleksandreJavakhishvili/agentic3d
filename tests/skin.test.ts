import './isolated.js'
import { skinAuditSampler } from '../src/characters/skin.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { rigidWasmFile } from '../src/portable/files.js'
import { evaluate, skinSampler, glb, motionFrames, openStudio } from '../src/sdk.js'
import { frameSampler } from '../src/scene.js'
import { gameFrames, freezeGame } from '../src/game/capture.js'
import mesh from '../examples/mesh.json' with { type: 'json' }
import orbit from '../examples/orbit-arcade.json' with { type: 'json' }

const rigs = {
  front: {
    root: [-7, 0, 0],
    joint: [0, 0, 0],
    tip: [7, 0, 0],
    target: [7, 0, 0],
    pole: [0, -5, 0],
    blend: 2,
  },
}
const animation = {
  duration: 1,
  tracks: [
    {
      target: 'rigs.front.target',
      keys: [
        { time: 0, value: [7, 0, 0] },
        { time: 1, value: [3, 4, 0] },
      ],
    },
  ],
}
test('rig motion keeps topology, shared assets, random seeks, wasm and GLB in sync', async () => {
  const rest = evaluate({ ...mesh, rigs, animation })
  const sample = frameSampler(rest)
  const source = rest.model.meshes['asset-wedge']
  const wasm = skinSampler(
    source.positions,
    [14, 5, 6],
    new WebAssembly.Module(readFileSync(rigidWasmFile)),
  )
  const poses = []
  for await (const frame of motionFrames(rest.scene, [0, 0.5, 1])) {
    const geom = frame.model.meshes['rig-front']
    assert.deepEqual(geom.indices, source.indices)
    assert.deepEqual(geom.positions, wasm(frame.scene.rigs!.front))
    assert.equal(frame.model.objects.back.mesh, 'asset-wedge')
    poses.push(geom.positions)
  }
  assert.deepEqual(poses[0], source.positions)
  assert.notDeepEqual(poses[0], poses[1])
  assert.notDeepEqual(poses[1], poses[2])
  for (const i of [2, 0, 1, 0])
    assert.deepEqual(sample(i / 2).model.meshes['rig-front'].positions, poses[i])
  const bytes = await glb(rest, { motion: { fps: 2 } })
  const report = await createRequire(import.meta.url)('gltf-validator').validateBytes(bytes)
  assert.equal(report.issues.numErrors, 0, JSON.stringify(report.issues.messages))
  const data = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString())
  assert.equal(
    data.meshes[data.nodes.find((n: { name: string }) => n.name === 'front').mesh].primitives[0].targets
      .length,
    2,
  )
  assert.throws(() => evaluate({ ...mesh, animation }), /Missing rig/)
  assert.throws(
    () => evaluate({ ...mesh, rigs: { front: { ...rigs.front, target: [10, 0, 0] } } }),
    /outside reachable/,
  )
})
test('rigged moving decoration survives game capture and freeze', async () => {
  const rest = evaluate({
    ...orbit,
    assets: { ...mesh.assets },
    parts: {
      ...orbit.parts,
      front: { ...mesh.parts.front, parent: 'pearl', material: orbit.parts.pearl.material },
    },
    rigs,
    animation: { ...orbit.animation, tracks: [...orbit.animation.tracks, ...animation.tracks] },
  })
  const replay = { inputs: [{ x: 0, y: 0, ticks: 10 }] }
  const expected = frameSampler(rest)(10 * rest.scene.physics!.dt).model.meshes['rig-front'].positions
  assert.notDeepEqual(expected, rest.model.meshes['rig-front'].positions)
  for await (const frame of gameFrames(rest.scene, replay, [10]))
    assert.deepEqual(frame.model.meshes['rig-front'].positions, expected)
  assert.deepEqual(
    evaluate(await freezeGame(rest.scene, replay)).model.meshes['rig-front'].positions,
    expected,
  )
})
test('saved arm binds without changing the rest shape and accepts target-only edits', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const start = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Start',
    scene: JSON.parse(JSON.stringify(mesh)),
  })
  const arm = await studio.call('character_arm', {
    base: start.revision,
    label: 'Arm',
    name: 'arm',
    material: 'clay',
    shoulder: [0, 0, 300],
    elbow: [0, 0, 0],
    wrist: [270, 0, 20],
    resolution: 48,
  })
  const { rig, revision } = await studio.call('bind_arm', {
    base: arm.revision,
    name: 'arm',
    label: 'Bind',
  })
  const [x, y, z] = rig.tip
  const audit = await studio.call('audit_skin', {
    revision,
    name: 'arm',
    selfContact: true,
    times: [0, 1],
    blends: [180],
    changes: {
      animation: {
        duration: 1,
        tracks: [
          {
            target: 'rigs.arm.target',
            keys: [
              { time: 0, value: rig.tip },
              { time: 1, value: [x - 65, y - 40, z + 240] },
            ],
          },
        ],
      },
    },
  })
  assert.ok(audit.results[0].nonpositive > 0)
  assert.equal(audit.results[0].worstTime, 1)
  assert.equal(audit.results[0].selfContact?.failedSamples, 1)
  assert.equal(audit.results[0].selfContact?.firstFailure?.time, 1)
  assert.equal(audit.results[1].selfContact?.failedSamples, 0)
  assert.equal(audit.results[1].nonpositive, 0)
  assert.deepEqual(audit.changes, { rigs: { arm: { blend: 180 } } })
  assert.equal((await studio.call('inspect', {})).revision, revision)
  const read = async () => evaluate((await studio.call('inspect', {})).scene).model.meshes
  const original = await read()
  assert.deepEqual(original['rig-arm'].positions, original['asset-arm'].positions)
  await studio.call('edit', {
    base: revision,
    label: 'Reach',
    changes: { rigs: { arm: { target: [rig.tip[0], rig.tip[1], rig.tip[2] + 80] } } },
  })
  assert.notDeepEqual((await read())['rig-arm'].positions, original['rig-arm'].positions)
})

test('skin audit agrees across bindings and retains source points across samples', () => {
  const module = new WebAssembly.Module(readFileSync(rigidWasmFile))
  const readings = [undefined, module].map((binding) => {
    const sample = skinAuditSampler([0, 0.5, 0, -0.5, 0, 0], [4, 2, 1], binding)
    const pose: Parameters<typeof sample>[0] = {
      root: [-2, 0, 0],
      joint: [0, 0, 0],
      tip: [2, 0, 0],
      target: [0, 2, 0],
      pole: [0, 0, 0],
      blend: 0.6,
    }
    const folded = sample(pose)
    assert.equal(sample({ ...pose, target: pose.tip }).minimum, 1)
    assert.deepEqual(sample(pose), folded)
    assert.equal(folded.nonpositive, 1)
    assert.equal(folded.vertex, 0)
    return folded
  })
  assert.deepEqual(readings[0], readings[1])
})
