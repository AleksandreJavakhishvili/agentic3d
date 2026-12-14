import './isolated.js'
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { openStudio, sceneSchema } from '../src/sdk.js'
import { sha256 } from '../src/digest.js'
import { contactSource, contactCertificate } from '../src/physics/certificate.js'
import stress from '../examples/contact-stress.json' with { type: 'json' }
import rolling from '../examples/rolling.json' with { type: 'json' }
import { incompatibleSupports } from '../examples/incompatible-supports.js'

test('native certificates select unsampled points without changing playback or revision', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Contact proof',
    scene: sceneSchema.parse(stress),
  })
  const args = { revision, steps: 6, stride: 6, profile: true }
  const filter = { tick: 3, pair: ['middle', 'left'] as [string, string], substep: 2, point: 0 }
  const out = await studio.call('simulate', { ...args, certificate: filter })
  const plain = await studio.call('simulate', args)
  assert.deepEqual(out.frames, plain.frames)
  assert.deepEqual(out.profile!.diagnostics, plain.profile!.diagnostics)
  assert.equal(plain.certificate, undefined)
  const cert = out.certificate!
  assert.equal(cert.status, 'unchecked')
  assert.equal(cert.revision, revision)
  assert.ok(cert.points > 0)
  const text = await readFile(cert.observations, 'utf8')
  const source = await readFile(cert.lean, 'utf8')
  assert.equal(sha256(text), cert.sha256)
  assert.equal(sha256(source), cert.leanSha256)
  assert.equal((await contactSource(text)).source, source)
  assert.equal(source.match(/theorem contact/g)?.length, cert.points)
  const packet = JSON.parse(text)
  for (const point of packet.samples) {
    assert.equal(point.tick, 3)
    assert.equal(point.substep, 2)
    assert.equal(point.point, 0)
    assert.deepEqual(point.pair.slice().sort(), ['left', 'middle'])
  }
  const first = packet.samples[0]
  const collector = contactCertificate(filter, 6)
  for (let i = 0; i < 256; i++) collector.record(first)
  assert.throws(() => collector.record(first), /256/)
  first.before[0] = '0; sorry'
  await assert.rejects(contactSource(JSON.stringify(packet)))
  first.before[0] = 0
  first.tick = 4
  await assert.rejects(contactSource(JSON.stringify(packet)), /outside/)
  for (const [certificate, error] of [
    [{ tick: 7 }, /exceeds/],
    [{ tick: 3, point: 200 }, /No contact/],
  ] as const)
    await assert.rejects(studio.call('simulate', { ...args, certificate }), error)
  await assert.rejects(
    studio.call('simulate', { ...args, backend: 'rapier', certificate: filter }),
    /native physics/,
  )
  assert.equal((await studio.call('inspect', {})).revision, revision)
})

test(
  'Lean checks regenerated observations and rejects tampering and incompatible motion',
  { skip: !process.env.TEST_LEAN },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    function check(path: string, digest?: string) {
      return spawnSync(
        process.execPath,
        ['--import', 'tsx', 'tools/check-contacts.ts', path, ...(digest ? [digest] : [])],
        { encoding: 'utf8' },
      )
    }
    for (const scene of [rolling, incompatibleSupports]) {
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        label: 'Check contacts',
        scene: sceneSchema.parse(scene),
      })
      const result = await studio.call('simulate', {
        revision,
        steps: 3,
        backend: 'native',
        certificate: { tick: 3, check: true },
      })
      const cert = result.certificate!
      assert.equal(cert.status, scene === rolling ? 'verified' : 'rejected')
      if (cert.status === 'rejected')
        assert.ok(cert.failedSample >= 0 && cert.failedSample < cert.points)
      await writeFile(cert.lean, 'invalid file intentionally ignored')
      const checked = check(cert.observations, cert.sha256)
      if (scene === rolling) {
        assert.equal(checked.status, 0, checked.stderr)
        assert.equal(JSON.parse(checked.stdout).leanSha256, cert.leanSha256)
        const packet = JSON.parse(await readFile(cert.observations, 'utf8'))
        packet.samples[0].normal = [0, 0, 0]
        await writeFile(cert.observations, JSON.stringify(packet))
        assert.match(check(cert.observations, cert.sha256).stderr, /SHA-256 mismatch/)
        const rejected = check(cert.observations)
        assert.equal(rejected.status, 1)
        assert.match(rejected.stderr, /is false/)
      } else {
        assert.equal(checked.status, 1)
        assert.match(checked.stderr, /is false/)
      }
    }
  },
)
