// Run in this directory with AGENTIC3D_HOME=$(mktemp -d) node --import tsx spin.ts
import assert from 'node:assert/strict'
import { getBounds, NodeIO } from '@gltf-transform/core'

async function main() {
  const io = new NodeIO()
  const doc = await io.read('product.glb')
  const root = doc.getRoot()
  const [scene] = root.listScenes()
  const { min, max } = getBounds(scene)
  // This product is already centered on Y to floating-point precision.
  for (const axis of [0, 2]) assert(Math.abs(min[axis] + max[axis]) < 1e-12)
  const pivot = doc.createNode('Turntable')
  for (const child of scene.listChildren()) {
    scene.removeChild(child)
    pivot.addChild(child)
  }
  scene.addChild(pivot)

  // LINEAR quaternion interpolation uses slerp. End at -identity to
  // continue in the same direction through the last quarter turn.
  const buffer = root.listBuffers()[0]
  const times = doc.createAccessor().setBuffer(buffer).setType('SCALAR')
    .setArray(new Float32Array([0, 1, 2, 3, 4]))
  const q = Math.SQRT1_2
  const rotations = doc.createAccessor().setBuffer(buffer).setType('VEC4')
    .setArray(new Float32Array([
      0, 0, 0, 1,
      0, q, 0, q,
      0, 1, 0, 0,
      0, q, 0, -q,
      0, 0, 0, -1,
    ]))
  const sampler = doc.createAnimationSampler().setInterpolation('LINEAR')
    .setInput(times).setOutput(rotations)
  const channel = doc.createAnimationChannel().setTargetNode(pivot)
    .setTargetPath('rotation').setSampler(sampler)
  doc.createAnimation('Turntable').addSampler(sampler).addChannel(channel)
  await io.write('spin.glb', doc)

  const result = (await io.read('spin.glb')).getRoot()
  const [outScene] = result.listScenes()
  assert.deepEqual(getBounds(outScene), { min, max })
  const { json: before } = await io.readAsJSON('product.glb')
  const { json: after } = await io.readAsJSON('spin.glb')
  for (const key of ['meshes', 'materials', 'textures', 'images', 'samplers'] as const)
    assert.deepEqual(after[key], before[key])
  assert.deepEqual(after.nodes!.slice(0, -1), before.nodes)
  assert.deepEqual(after.nodes!.at(-1), { name: 'Turntable', children: before.scenes![0].nodes })
  assert.deepEqual(after.scenes![0].nodes, [before.nodes!.length])
  assert(!after.cameras && !after.extensions)
  const data = result.listAccessors()
  assert.equal(data.length, before.accessors!.length + 2)
  // Compare original vertex and index data independently of buffer packing.
  const source = (await io.read('product.glb')).getRoot()
  source.listAccessors().forEach((a, i) => assert.deepEqual(data[i].getArray(), a.getArray()))
  source.listTextures().forEach((t, i) => assert.deepEqual(result.listTextures()[i].getImage(), t.getImage()))
  assert.equal(result.listAnimations().length, 1)
  const [clip] = result.listAnimations()
  assert.equal(clip.listChannels().length, 1)
  assert.equal(clip.listSamplers().length, 1)
  const [track] = clip.listChannels()
  assert.equal(track.getTargetNode(), outScene.listChildren()[0])
  assert.equal(track.getTargetPath(), 'rotation')
  const keys = track.getSampler()!
  assert.equal(keys.getInterpolation(), 'LINEAR')
  assert.deepEqual(keys.getInput()!.getArray(), new Float32Array([0, 1, 2, 3, 4]))
  const values = keys.getOutput()!
  assert.equal(values.getCount(), 5)
  for (let i = 0; i <= 4; i++) {
    const [x, y, z, w] = values.getElement(i, [])
    assert(x === 0 && z === 0 && Math.abs(Math.hypot(y, w) - 1) < 1e-6)
    assert(Math.abs(2 * Math.atan2(y, w) - i * Math.PI / 2) < 1e-6)
  }
  console.log('Verified spin.glb', result.listMeshes().length, 'meshes,',
    result.listMaterials().length, 'materials, floor Y', min[1], '4s at 90°/s')
}
main().catch(error => { console.error(String(error).slice(0, 700)); process.exitCode = 1 })
