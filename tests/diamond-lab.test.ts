import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openStudio, evaluate } from '../src/sdk.js'
import { rotateRig, panels } from '../src/optics.js'
import example from '../examples/allegra.json' with { type: 'json' }

test('light rotation preserves the shot and rotates panel targets and overhead strips', () => {
  const scene = evaluate(example).scene
  scene.lights = {
    top: { ...scene.lights.key, position: [0, 0, 5], height: 2 },
    side: { ...scene.lights.key, target: [1, 0, 0] },
  }
  const rotated = rotateRig(scene, 90)
  assert.deepEqual(rotated.camera, scene.camera)
  assert.equal(rotated.environment?.yaw, 90)
  assert.equal(rotated.lights.side.target?.[1], 1)
  assert.equal(scene.lights.side.target?.[1], 0)
  assert.ok(panels(rotated)[0].right.y > 0.999)
})
test('ranked search feeds the lab, rejects unsafe sizes and incompatible settings', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const input = { crowns: [32, 34], pavilions: [39, 41], tables: [0.57], limit: 2 }
  const result = await studio.call('diamond_search', input)
  assert.equal(result.tested, 4)
  assert.equal(result.cuts.length, 2)
  assert.ok(result.best[0].returnFraction >= result.best[1].returnFraction)
  await assert.rejects(studio.call('diamond_lab', { view: 'ring', cuts: [{ cut: 'pear' }] }), /round/)
  await assert.rejects(studio.call('diamond_lab', { steps: 36, size: 1024 }), /budget/)
  await assert.rejects(studio.call('diamond_search', { tables: [0.9] }))
})
test(
  'rendered lab writes portable scenes and never changes history',
  { skip: !process.env.TEST_RENDER },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const before = await studio.call('history', {})
    const { cuts } = await studio.call('diamond_search', {
      cuts: ['emerald'],
      crowns: [32],
      pavilions: [40],
      tables: [0.57],
    })
    for (const view of ['loose', 'ring'] as const) {
      const study = await studio.call('diamond_lab', {
        view,
        cuts: view === 'loose' ? cuts : [{ pavilionAngle: 41 }],
        size: 64,
        samples: 2,
        steps: 3,
        rigs: ['pin', 'scene'],
        backend: 'cpu',
        color: '#aaccff',
      })
      assert.equal(study.items.length, 2)
      assert.deepEqual(study.angles, [0, 120, 240])
      assert.match(await readFile(study.html, 'utf8'), /data:image\/png;base64/)
      for (const item of study.items) {
        assert.ok(item.sparkle > 0 && item.sparkle < 1)
        const { scene } = evaluate(JSON.parse(await readFile(join(study.directory, item.scene), 'utf8')))
        assert.equal(scene.materials.stone.color, '#aaccff')
        if (view === 'ring') assert.equal(scene.parameters.pavilionAngle, 41)
        else assert.equal(scene.shapes?.gem.kind, 'diamond')
      }
    }
    assert.deepEqual(await studio.call('history', {}), before)
  },
)
