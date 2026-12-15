import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  characterSculpt,
  characterSkin,
  evaluate,
  openStudio,
  sculptArm,
  type CharacterAssembly,
  type Input,
} from '../src/sdk.js'
import mesh from '../examples/mesh.json' with { type: 'json' }

test('character_arm adds one editable arm to an unrelated project atomically', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision: base } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Wedges',
    scene: JSON.parse(JSON.stringify(mesh)),
  })
  const request: Input<'character_arm'> = {
    base,
    label: 'Reach',
    name: 'reach',
    material: 'clay',
    shoulder: [0, 0, 300],
    elbow: [0, 0, 0],
    wrist: [270, 0, 20],
    resolution: 48,
  }
  await assert.rejects(studio.call('character_arm', { ...request, wrist: request.elbow }), /Coincident/)
  const result = await studio.call('character_arm', request)
  assert.equal(result.components, 1)
  assert.deepEqual(result.audit.edges, { boundary: 0, nonManifold: 0, windingConflicts: 0 })
  const { scene } = await studio.call('inspect', {})
  const restored = evaluate(JSON.parse(JSON.stringify(scene))).scene
  assert.equal(Object.keys(restored.fusions!.reach.inputs).length, 6)
  assert.equal(restored.parts!.reach.asset, 'reach')
  assert.deepEqual(restored.parts!.front, evaluate(mesh).scene.parts!.front)
  assert.equal(restored.parts!.reach_upper, undefined)
  await assert.rejects(
    studio.call('character_arm', { ...request, base: result.revision }),
    /already exists/,
  )
  assert.equal((await studio.call('inspect', {})).revision, result.revision)
})

test('mirrored limbs preserve wrist placement and disconnected groups fail', () => {
  const assembly: CharacterAssembly = { parts: {}, assets: {}, shapes: {} }
  const groups = [false, true].map((mirror) => {
    const name = mirror ? 'left' : 'right'
    const model = characterSculpt(assembly, { prefix: name, mirror, origin: [0, 5, 0], scale: 2 })
    const arm = sculptArm(model, {
      shoulder: [80, 0, 60],
      elbow: [80, 0, 0],
      wrist: [130, 0, 0],
      skin: 'clay',
    })
    const [x, y, z] = arm.distal(0, 0, 0)
    assert.ok(Math.abs(x - (mirror ? -260 : 260)) < 1e-8 && y === 5 && Math.abs(z) < 1e-8)
    return { name, parts: arm.parts, smooth: 8, resolution: 48 }
  })
  const source = evaluate({ ...mesh, ...assembly }).scene
  const skin = characterSkin(source, groups)
  assert.deepEqual(Object.keys(skin.parts!).sort(), ['left', 'right'])
  assert.throws(
    () => characterSkin(source, [{ ...groups[0], parts: groups.flatMap((g) => g.parts) }]),
    /continuous/,
  )
  assert.equal(Object.keys(source.parts!).length, 12)
})
