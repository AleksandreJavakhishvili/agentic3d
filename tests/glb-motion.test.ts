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
