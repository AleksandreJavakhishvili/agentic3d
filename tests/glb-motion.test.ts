import './isolated.js'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { NodeIO, type Node } from '@gltf-transform/core'
import { KHRLightsPunctual } from '@gltf-transform/extensions'
import { Matrix4, Quaternion, Vector3 } from 'three'
import animation from '../examples/animation.json' with { type: 'json' }
import physics from '../examples/physics.json' with { type: 'json' }
import { glb } from '../src/glb.js'
import { simulate } from '../src/physics.js'
import { evaluate } from '../src/scene.js'

import lantern from '../examples/lantern-run.json' with { type: 'json' }
import run from '../examples/replays/lantern-run.json' with { type: 'json' }
import orchard from '../examples/orchard.json' with { type: 'json' }
import route from '../examples/replays/orchard.json' with { type: 'json' }
import { freezeGame } from '../src/game/capture.js'
import { skyChimes } from '../examples/sky-chimes.js'
import chimes from '../examples/replays/sky-chimes-native.json' with { type: 'json' }

const validator = createRequire(import.meta.url)('gltf-validator')
const io = new NodeIO().registerExtensions([KHRLightsPunctual])
const times = Array.from({ length: 13 }, (_, i) => i / 12)

async function readMotion(scene: unknown) {
  const bytes = await glb(evaluate(scene), { motion: { fps: 12, duration: 1 } })
  const { issues } = await validator.validateBytes(bytes)
  assert.equal(issues.messages.length, 0, JSON.stringify(issues.messages.slice(0, 3)))
  const root = (await io.readBinary(bytes)).getRoot()
  const clips = root.listAnimations()
  assert.equal(clips.length, 1)
  const channels = clips[0].listChannels()
  function samples(node: Node, path: 'translation' | 'rotation') {
    const channel = channels.find((c) => c.getTargetNode() === node && c.getTargetPath() === path)
    const sampler = channel?.getSampler()
    assert.ok(sampler, node.getName() + ' ' + path)
    assert.deepEqual(Array.from(sampler.getInput()!.getArray()!), times.map(Math.fround))
    const output = sampler.getOutput()!
    assert.equal(output.getCount(), times.length)
    return times.map((_, i) => output.getElement(i, []))
  }
  return { nodes: root.listNodes(), samples }
}

test('GLB motion is opt-in even for an animated scene', async () => {
  const doc = await io.readBinary(await glb(evaluate(animation)))
  assert.equal(doc.getRoot().listAnimations().length, 0)
})

test('baked marble and attached marker follow the simulated pose through the bounce', async () => {
  const scene = {
    ...physics,
    parts: {
      ...physics.parts,
      marker: {
        parent: 'marble',
        shape: 'box',
        material: 'rim',
        dimensions: [1, 2, 3],
        position: [0, 0, 6],
      },
    },
  }
  const { nodes, samples } = await readMotion(scene)
  const marble = nodes.find((n) => n.getName() === 'marble')!
  const marker = nodes.find((n) => n.getName() === 'marker')!
  const positions = samples(marble, 'translation')
  const rotations = samples(marble, 'rotation')
  const markerPositions = samples(marker, 'translation')
  const markerRotations = samples(marker, 'rotation')
  assert.deepEqual(marker.getScale(), [1, 2, 3])
  const { frames } = await simulate(evaluate(scene), 120, 10)
  for (const [i, { transforms }] of frames.entries()) {
    const matrix = new Matrix4().fromArray(transforms.marble)
    const center = new Vector3().setFromMatrixPosition(matrix)
    const orientation = new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(matrix))
    const point = new Vector3(0, 0, 6).applyQuaternion(orientation).add(center)
    assert.ok(new Vector3().fromArray(positions[i]).distanceTo(center) < 1e-4)
    for (const q of [rotations[i], markerRotations[i]]) {
      assert.ok(new Quaternion().fromArray(q).normalize().angleTo(orientation) < 1e-4)
    }
    assert.ok(new Vector3().fromArray(markerPositions[i]).distanceTo(point) < 1e-4)
  }
})

test('a full turn keeps adjacent quaternion signs continuous through the loop endpoint', async () => {
  const { nodes, samples } = await readMotion({
    ...animation,
    animation: {
      duration: 1,
      loop: true,
      tracks: [
        {
          target: 'parts.vane.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 360] },
          ],
        },
      ],
    },
  })
  const vane = nodes.find((n) => n.getName() === 'vane')!
  const rotations = samples(vane, 'rotation').map((q) => new Quaternion().fromArray(q))
  for (const [i, q] of rotations.entries()) {
    const expected = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), times[i] * 2 * Math.PI)
    assert.ok(Math.abs(q.length() - 1) < 1e-6)
    assert.ok(q.normalize().angleTo(expected) < 1e-5)
    if (i) assert.ok(q.dot(rotations[i - 1]) > 0, 'sign flip at sample ' + i)
  }
})

test('camera and punctual light translations are baked in Y-up metres', async () => {
  const { nodes, samples } = await readMotion({
    ...animation,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'camera.eye',
          keys: [
            { time: 0, value: [10, -30, 20] },
            { time: 1, value: [50, -10, 30] },
          ],
        },
        {
          target: 'lights.key.position',
          keys: [
            { time: 0, value: [-40, 20, 60] },
            { time: 1, value: [-20, -20, 30] },
          ],
        },
      ],
    },
  })
  const camera = nodes.find((n) => n.getCamera())!
  const key = nodes.find((n) => n.getName() === 'key' && n.getExtension('KHR_lights_punctual'))!
  const eyes = samples(camera, 'translation')
  const lights = samples(key, 'translation')
  for (const [i, t] of times.entries()) {
    const eye = new Vector3(10 + 40 * t, 20 + 10 * t, 30 - 20 * t).divideScalar(1000)
    const light = new Vector3(-40 + 20 * t, 60 - 30 * t, -20 + 40 * t).divideScalar(1000)
    assert.ok(new Vector3().fromArray(eyes[i]).distanceTo(eye) < 1e-7)
    assert.ok(new Vector3().fromArray(lights[i]).distanceTo(light) < 1e-7)
  }
})

test('a replay keeps objects visible until the pickup tick and holds the requested final pose', async () => {
  const scene = evaluate(orchard)
  const replay = { ...route, tick: 150 }
  const bytes = await glb(scene, { motion: { fps: 24, duration: 1.5 }, replay })
  const { issues } = await validator.validateBytes(bytes)
  assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages.slice(0, 3)))
  const root = (await io.readBinary(bytes)).getRoot()
  const clip = root.listAnimations()[0]
  function sampler(name: string, path: string) {
    const result = clip
      .listChannels()
      .find((c) => c.getTargetNode()?.getName() === name && c.getTargetPath() === path)
      ?.getSampler()
    assert.ok(result, name + ' ' + path)
    return result
  }
  const visibility = sampler('door visibility', 'scale')
  assert.equal(visibility.getInterpolation(), 'STEP')
  const scale = visibility.getOutput()!
  assert.deepEqual(Array.from(visibility.getInput()!.getArray()!), [0, Math.fround(143 / 120), 1.5])
  assert.deepEqual(scale.getElement(0, []), [1, 1, 1])
  assert.deepEqual(scale.getElement(1, []), [0, 0, 0])
  const door = root.listNodes().find((n) => n.getName() === 'door')!
  assert.equal(door.getParentNode()?.getName(), 'door visibility')
  assert.deepEqual(door.getScale(), orchard.parts.door.dimensions)
  const player = sampler('moon', 'translation')
  assert.equal(player.getInterpolation(), 'LINEAR')
  const final = await freezeGame(scene.scene, replay)
  for (const i of [30, 36])
    assert.deepEqual(player.getOutput()!.getElement(i, []), final.parts!.moon.position.map(Math.fround))
  await assert.rejects(
    glb(scene, { motion: {}, replay, simulation: { tick: 5 } }),
    /simulation or replay/,
  )
  await assert.rejects(glb(scene, { motion: {}, replay: { ...route, tick: 651 } }), /exceeds recording/)
})

test('replay GLB carries cloth deformation through sampled game poses', async () => {
  const scene = skyChimes()
  scene.physics!.backend = 'native'
  const bytes = await glb(evaluate(scene), { motion: { fps: 20 }, replay: { ...chimes, tick: 24 } })
  const { issues } = await validator.validateBytes(bytes)
  assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages.slice(0, 3)))
  const root = (await io.readBinary(bytes)).getRoot()
  const weights = root
    .listAnimations()[0]
    .listChannels()
    .find((c) => c.getTargetPath() === 'weights' && c.getTargetNode()?.getName() === 'net')
  assert.ok(weights)
  assert.ok(weights.getSampler()!.getOutput()!.getArray()!.includes(1))
})

test('a two-tick hide and reveal survives between sparse motion samples', async () => {
  const rules = [2, 4].map((ticks) => ({
    once: true,
    on: { type: 'timer', ticks },
    actions: [{ type: 'enable', target: 'door', value: ticks === 4 }],
  }))
  const scene = evaluate({ ...orchard, game: { ...orchard.game, rules } })
  const bytes = await glb(scene, { motion: { fps: 1 }, replay: { inputs: [{ x: 0, y: 0, ticks: 12 }] } })
  const root = (await io.readBinary(bytes)).getRoot()
  const track = root
    .listAnimations()[0]
    .listChannels()
    .find((c) => c.getTargetNode()?.getName() === 'door visibility')!
    .getSampler()!
  assert.deepEqual(
    Array.from(track.getInput()!.getArray()!),
    [0, 2 / 120, 4 / 120, 12 / 120].map(Math.fround),
  )
  assert.deepEqual(Array.from(track.getOutput()!.getArray()!), [1, 1, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1])
})

test('sandbox follow camera bakes the tracked eye in metres', async () => {
  const scene = evaluate(lantern)
  const replay = { ...run, tick: 120 }
  const expected = await freezeGame(scene.scene, replay)
  const root = (await io.readBinary(await glb(scene, { motion: { fps: 15 }, replay }))).getRoot()
  const eye = root
    .listAnimations()[0]
    .listChannels()
    .find((c) => c.getTargetPath() === 'translation' && c.getTargetNode()?.getCamera())!
    .getSampler()!
    .getOutput()!
  const [x, y, z] = expected.camera.eye
  assert.deepEqual(
    eye.getElement(eye.getCount() - 1, []),
    [x / 1000, z / 1000, -y / 1000].map(Math.fround),
  )
  await assert.rejects(glb(scene, { motion: {}, replay: { ...run, tick: 0 } }), /tick-zero/)
})

test('nested rigid attachments follow rotations between keys without parent dimensions', async () => {
  const frame = evaluate({
    ...animation,
    parts: {
      tip: { ...animation.parts.base, parent: 'arm', dimensions: [1, 2, 3], position: [0, 0, 6] },
      arm: { ...animation.parts.vane, parent: 'vane', dimensions: [14, 2, 3], position: [10, 0, 0] },
      vane: animation.parts.vane,
    },
    animation: {
      duration: 1,
      loop: false,
      tracks: [
        {
          target: 'parts.vane.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 0, 120] },
          ],
        },
        {
          target: 'parts.arm.rotation',
          keys: [
            { time: 0, value: [0, 0, 0] },
            { time: 1, value: [0, 90, 0] },
          ],
        },
      ],
    },
  })
  const bytes = await glb(frame, { motion: { fps: 1 }, shot: false })
  const { issues } = await validator.validateBytes(bytes)
  assert.equal(issues.numErrors, 0, JSON.stringify(issues.messages.slice(0, 3)))
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js')
  const { AnimationMixer, LoopOnce } = await import('three')
  const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const mixer = new AnimationMixer(scene)
  const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1)
  action.clampWhenFinished = true
  action.play()
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    mixer.setTime(t)
    scene.updateMatrixWorld(true)
    const tip = scene.getObjectByName('tip')!
    const world = tip.getWorldPosition(new Vector3())
    const expected = new Vector3(0, 0, 6)
      .applyAxisAngle(new Vector3(0, 1, 0), (t * Math.PI) / 2)
      .add(new Vector3(10, 0, 0))
      .applyAxisAngle(new Vector3(0, 0, 1), (t * 2 * Math.PI) / 3)
      .add(new Vector3(0, 0, 4))
    assert.ok(new Vector3(world.x, -world.z, world.y).multiplyScalar(1000).distanceTo(expected) < 1e-5)
    assert.ok(
      tip
        .getWorldScale(new Vector3())
        .multiplyScalar(1000)
        .distanceTo(new Vector3(1, 2, 3)) < 1e-5,
    )
  }
})
