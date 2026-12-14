import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { openStudio } from '../src/sdk.js'
import { contactSource, checkContactSource } from '../src/physics/certificate.js'
import { crossingScene, movingCrossing } from '../examples/fiber-crossing.js'

const fiber = { entity: 'brush', body: 'shoe', link: 1 }
const check = !!process.env.TEST_LEAN
for (const backend of ['native', 'rapier'] as const) {
  test(
    backend + ' fiber certificate captures an unsampled impact without affecting playback',
    async (t) => {
      const studio = openStudio()
      t.after(() => studio.close())
      const scene = crossingScene(backend, 'sphere', [-14, 5, 9], false, [960, 0, 0], true)
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        label: 'Crossing',
        scene,
      })
      const args = { revision, steps: 3, stride: 3 }
      const out = await studio.call('simulate', { ...args, certificate: { fiber, tick: 1, check } })
      assert.deepEqual(out.frames, (await studio.call('simulate', args)).frames)
      const cert = out.certificate!
      assert.equal(cert.status, check ? 'verified' : 'unchecked', JSON.stringify(cert))
      const text = await readFile(cert.observations, 'utf8')
      const packet = JSON.parse(text)
      assert.equal(packet.version, 11)
      assert.ok(packet.fiber.entry.upper > 0.4)
      assert.ok(packet.fiber.entry.upper - packet.fiber.entry.lower <= 2 ** -24)
      assert.equal((await contactSource(text)).source, await readFile(cert.lean, 'utf8'))
      packet.fiber.link = 0
      await assert.rejects(contactSource(JSON.stringify(packet)), /fiber filter/)
      packet.fiber.link = 1
      if (check) {
        if (backend === 'native') delete packet.fiber.entry
        else packet.fiber.entry.t = 0
        const result = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
        assert.equal(result.status, 'rejected', JSON.stringify(result))
        if (result.status === 'rejected') assert.equal(result.failedCheck, 'fiber')
      }
    },
  )
  test(backend + ' oblique sphere crossing a translating and rotating brush', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Moving',
      scene: movingCrossing(backend),
    })
    const { certificate: cert } = await studio.call('simulate', {
      revision,
      steps: 1,
      certificate: { fiber: { ...fiber, link: 0 }, tick: 1, check },
    })
    assert.equal(cert!.status, check ? 'verified' : 'unchecked', JSON.stringify(cert))
    const { fiber: sample } = JSON.parse(await readFile(cert!.observations, 'utf8'))
    for (const key of ['joint', 'end', 'center'])
      assert.notDeepEqual(sample.before[key], sample.after[key])
    assert.ok(sample.entry.lower > 0.43 && sample.entry.upper < 0.44)
  })
  test(backend + ' broad-phase misses are independently checked for a moving carrier', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const scene = crossingScene(backend, 'sphere', [45, 5, 9], false, [0, 0, 0], true)
    scene.physics!.substeps = 2
    Object.assign(scene.physics!.bodies, {
      pad: { type: 'dynamic', shape: 'box', mass: 1, velocity: [120, 0, 0] },
    })
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Clear',
      scene,
    })
    const { certificate: cert } = await studio.call('simulate', {
      revision,
      steps: 2,
      certificate: { fiber: { ...fiber, link: 0 }, tick: 2, substep: 2, check },
    })
    assert.equal(cert!.status, check ? 'verified' : 'unchecked', JSON.stringify(cert))
    const packet = JSON.parse(await readFile(cert!.observations, 'utf8'))
    assert.equal(packet.fiber.substep, 2)
    assert.notDeepEqual(packet.fiber.before.end, packet.fiber.after.end)
    assert.equal(packet.fiber.entry, undefined)
    assert.ok(packet.fiber.endRadius > packet.fiber.jointRadius)
  })
}
test('fiber selection rejects invalid combinations, invalid links and non-spherical targets', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const scene = crossingScene('native', 'box', [-14, 5, 9], false, [960, 0, 0], true)
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Unsupported',
    scene,
  })
  const args = { revision, steps: 1 }
  await assert.rejects(
    studio.call('simulate', { ...args, certificate: { tick: 1, fiber, mechanical: true } }),
    /only tick/,
  )
  await assert.rejects(
    studio.call('simulate', { ...args, certificate: { tick: 1, fiber } }),
    /sphere target/,
  )
  const other = crossingScene('native', 'sphere', [-14, 5, 9], false, [960, 0, 0], true)
  const next = await studio.call('replace', { base: revision, label: 'Sphere', scene: other })
  await assert.rejects(
    studio.call('simulate', {
      revision: next.revision,
      steps: 1,
      certificate: { tick: 1, fiber: { ...fiber, link: 2 } },
    }),
    /outside scene/,
  )
})
test('an inconclusive tangency is distinct from a rejected observation', { skip: !check }, async () => {
  const sample = {
    ...fiber,
    tick: 1,
    substep: 1,
    substeps: 1,
    radius: 1,
    jointRadius: 0.174,
    endRadius: 0,
    before: { joint: [-1, 3, 0], end: [-1, 1, 0], center: [0, 0, 0] },
    after: { joint: [2, 3, 0], end: [2, 1, 0], center: [0, 0, 0] },
  }
  const { source } = await contactSource(
    JSON.stringify({
      version: 11,
      filter: { tick: 1, fiber },
      revision: 1,
      sceneSha256: '0'.repeat(64),
      samples: [],
      fiber: sample,
    }),
  )
  const result = await checkContactSource(source)
  assert.equal(result.status, 'inconclusive', JSON.stringify(result))
})
