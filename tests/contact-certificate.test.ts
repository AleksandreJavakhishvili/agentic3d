import './isolated.js'
import { brushScene } from '../examples/brush.js'
import { coastingBrush } from '../examples/paired-brush.js'
import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { diagnoseImpact, openStudio, sceneSchema } from '../src/sdk.js'
import { sha256 } from '../src/digest.js'
import {
  contactSource,
  contactCertificate,
  checkContactPacket,
  checkContactSource,
} from '../src/physics/certificate.js'
import marble from '../examples/physics.json' with { type: 'json' }
import wave from '../examples/pendulum-wave.json' with { type: 'json' }
import graze from '../examples/glancing.json' with { type: 'json' }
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
    function check(path: string, digest?: string, scenePath?: string) {
      return spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          'tools/check-contacts.ts',
          path,
          ...(digest ? [digest] : []),
          ...(scenePath ? [scenePath] : []),
        ],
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
        const scenePath = cert.observations + '.scene.json'
        await writeFile(
          scenePath,
          JSON.stringify({ ...rolling, physics: { ...rolling.physics, backend: 'native' } }),
        )
        const replayed = check(cert.observations, cert.sha256, scenePath)
        assert.equal(replayed.status, 0, replayed.stderr)
        assert.equal(JSON.parse(replayed.stdout).sceneReplayed, true)
        assert.match(
          check(cert.observations, cert.sha256, 'examples/glancing.json').stderr,
          /scene SHA-256 mismatch/,
        )
        // A renamed point still satisfies the local equations. Replaying
        // from the scene must reject it even with the new file's digest.
        const altered = structuredClone(packet)
        altered.samples[0].point += 100
        const data = JSON.stringify(altered)
        await writeFile(cert.observations, data)
        assert.equal(check(cert.observations, sha256(data)).status, 0)
        assert.match(check(cert.observations, sha256(data), scenePath).stderr, /did not reproduce/)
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

test('balance certificates cover complete solver subdivisions and reject incomplete records', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Balances',
    scene: sceneSchema.parse(stress),
  })
  const certificate = { tick: 3, balances: true }
  const result = await studio.call('simulate', { revision, steps: 3, profile: true, certificate })
  const cert = result.certificate!
  const data = JSON.parse(await readFile(cert.observations, 'utf8'))
  assert.equal(data.version, 2)
  assert.equal(cert.bodyChecks, 9)
  assert.equal(cert.energyChecks, 4)
  for (const partial of [{ point: 0 }, { pair: ['left', 'middle'] as [string, string] }])
    await assert.rejects(
      studio.call('simulate', { revision, steps: 3, certificate: { ...certificate, ...partial } }),
      /all points and pairs/,
    )
  await assert.rejects(
    contactSource(JSON.stringify({ ...data, samples: [...data.samples, data.samples[0]] })),
    /Duplicate/,
  )
  const bad = structuredClone(data)
  delete bad.samples[0].ends
  await assert.rejects(contactSource(JSON.stringify(bad)), /endpoints/)
  const last = data.samples.at(-1)
  last.ends[last.pair.indexOf('middle')].before.angular[0]++
  await assert.rejects(contactSource(JSON.stringify(data)), /Inconsistent/)
})

test(
  'Lean checks support work and detects altered body and group balances',
  { skip: !process.env.TEST_LEAN },
  async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const scene = structuredClone(incompatibleSupports)
    scene.animation!.tracks.pop()
    scene.physics!.bodies.right.type = 'fixed'
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Moving support',
      scene,
    })
    const result = await studio.call('simulate', {
      revision,
      steps: 3,
      profile: true,
      certificate: { tick: 3, balances: true, check: true },
    })
    const cert = result.certificate!
    assert.equal(cert.status, 'verified', JSON.stringify(cert))
    assert.ok(result.profile!.diagnostics!.impacts!.drivenGroups > 0)
    const text = await readFile(cert.observations, 'utf8')
    for (const field of ['angular', 'momentum', 'velocity', 'energy']) {
      const data = JSON.parse(text)
      const sample = data.samples.at(-1)
      const moving = sample.ends[sample.pair.indexOf('middle')]
      assert.ok(moving.after.velocity[0] > 0)
      if (field === 'energy') {
        // An offset in both momenta preserves the impulse difference.
        moving.before.momentum[0] += 1000
        moving.after.momentum[0] += 1000
      } else moving.after[field][1] += 100
      const { source } = await contactSource(JSON.stringify(data))
      const checked = await checkContactSource(source)
      assert.equal(checked.status, 'rejected', field)
      if (checked.status === 'rejected')
        assert.equal(
          checked.failedCheck,
          field === 'energy' ? 'energy' : field === 'velocity' ? 'relative' : 'body',
        )
    }
  },
)

test('scene sweep certificates preserve playback and reject altered first entry', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  for (const curved of [false, true]) {
    const scene = structuredClone(graze)
    if (curved) {
      scene.parts.left.position = [0, 2.005, 0]
      scene.physics.bodies.left.velocity = [0, -4.8, 0]
      scene.physics.gravity = [0, 1152, 0]
    }
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Sweep',
      scene: sceneSchema.parse(scene),
    })
    const args = { revision, steps: 1, profile: true }
    const plain = await studio.call('simulate', args)
    const result = await studio.call('simulate', {
      ...args,
      certificate: { tick: 1, sweeps: true, balances: curved, check: !!process.env.TEST_LEAN },
    })
    assert.deepEqual(result.frames, plain.frames)
    const cert = result.certificate!
    assert.equal(cert.sweepChecks, 1)
    assert.equal(cert.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(cert))
    const text = await readFile(cert.observations, 'utf8')
    const packet = JSON.parse(text)
    assert.equal(packet.version, 3)
    const sample = packet.samples[0]
    assert.equal(sample.sweep.radius, 2)
    assert.equal(sample.sweep.a[1], curved ? 0.04 : 0)
    assert.equal((await contactSource(text)).source, await readFile(cert.lean, 'utf8'))
    // Reversing every trajectory component preserves all separation
    // distances but disagrees with the recorded normal.
    if (curved) {
      for (const key of ['p', 'v', 'a']) sample.sweep[key] = sample.sweep[key].map((x: number) => -x)
    } else sample.sweep.fraction = 0.8
    if (process.env.TEST_LEAN) {
      const check = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
      assert.equal(check.status, 'rejected', JSON.stringify(check))
      if (check.status === 'rejected') {
        assert.equal(check.failedCheck, 'sweep')
        assert.equal(check.failedSample, 0)
      }
    }
    delete sample.sweep
    await assert.rejects(contactSource(JSON.stringify(packet)), /No sphere CCD splits/)
  }
})

test('carrier certificates isolate all fiber layers on each dynamic shape between saved frames', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  for (const shape of ['box', 'sphere', 'cylinder'] as const) {
    const scene = coastingBrush('native', 1e-6)
    scene.physics!.gravity = [0, 0, -9810]
    scene.physics!.bodies.lower.shape = shape
    scene.fibers!.extra = { ...scene.fibers!.coarse, seed: 454, count: 21 }
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Carrier ' + shape,
      scene,
    })
    const args = { revision, steps: 25, stride: 25 }
    const filter = { tick: 20, carrier: 'lower' }
    const out = await studio.call('simulate', {
      ...args,
      certificate: { ...filter, check: !!process.env.TEST_LEAN },
    })
    const plain = await studio.call('simulate', args)
    assert.deepEqual(out.frames, plain.frames)
    const cert = out.certificate!
    assert.equal(cert.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(cert))
    assert.equal(cert.carrierChecks, 2)
    assert.deepEqual(cert.layers, ['coarse', 'extra'])
    const data = await readFile(cert.observations, 'utf8')
    assert.equal(sha256(data), cert.sha256)
    assert.equal((await contactSource(data)).source, await readFile(cert.lean, 'utf8'))
    const { carrier } = JSON.parse(data)
    assert.equal(carrier.shape, shape)
    assert.ok(
      carrier.samples.some((s: { loads: { newtons: number[] }[] }) =>
        s.loads.some((l) => Math.hypot(...l.newtons) > 1e-6),
      ),
    )
    if (shape !== 'box') continue
    for (const change of [
      (c: typeof carrier) => c.samples.pop(),
      (c: typeof carrier) => c.samples.reverse(),
      (c: typeof carrier) => c.samples[1].loads.pop(),
      (c: typeof carrier) => (c.body = 'upper'),
      (c: typeof carrier) => c.tick++,
      (c: typeof carrier) => (c.samples[0].before.spinRadS[0] = '0; sorry'),
    ]) {
      const packet = JSON.parse(data)
      change(packet.carrier)
      await assert.rejects(contactSource(JSON.stringify(packet)))
    }
    if (process.env.TEST_LEAN) {
      const packet = JSON.parse(data)
      packet.carrier.samples[1].loads[0].newtons[0] += 0.01
      const result = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
      assert.equal(result.status, 'rejected', JSON.stringify(result))
      if (result.status === 'rejected') {
        assert.equal(result.failedCheck, 'carrier')
        assert.equal(result.failedSample, 1)
      }
    }
    for (const certFilter of [
      { ...filter, pair: ['lower', 'upper'] as [string, string] },
      { ...filter, substep: 1 },
      { ...filter, point: 0 },
    ]) {
      await assert.rejects(
        studio.call('simulate', { ...args, certificate: certFilter }),
        /cannot include/,
      )
    }
    await assert.rejects(
      studio.call('simulate', { ...args, certificate: filter, backend: 'rapier' }),
      /native physics/,
    )
    await assert.rejects(
      studio.call('simulate', { ...args, certificate: { ...filter, carrier: 'missing' } }),
      /dynamic carrier/,
    )
    await assert.rejects(
      studio.call('simulate', {
        ...args,
        certificate: filter,
        stop: { kind: 'physics', metric: 'speedMmS', entity: 'lower', atLeast: 1 },
      }),
      /before simulation ended/,
    )
  }
})

for (const backend of ['native', 'rapier'] as const)
  test(backend + ' mechanical certificate replays raw nodes between saved frames', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const scene = coastingBrush(backend, 1e-6)
    scene.physics!.substeps = 4
    scene.fibers!.coarse.count = 7
    scene.fibers!.fine.count = 5
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      scene,
      label: 'Mechanical',
    })
    const args = { revision, steps: 15, stride: 15 }
    const filter = {
      tick: 12,
      mechanical: true as const,
      ...(backend === 'native' ? { substep: 2 } : {}),
    }
    const out = await studio.call('simulate', {
      ...args,
      certificate: { ...filter, check: !!process.env.TEST_LEAN },
    })
    assert.deepEqual(out.frames, (await studio.call('simulate', args)).frames)
    const cert = out.certificate!
    assert.equal(cert.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(cert))
    assert.equal(cert.mechanicalChecks, 1)
    assert.equal(cert.nodes, 24)
    assert.equal(cert.solids, 2)
    assert.equal(cert.backend, backend)
    assert.equal(cert.substep, filter.substep ?? 4)
    const data = await readFile(cert.observations, 'utf8')
    assert.equal(sha256(data), cert.sha256)
    assert.equal((await contactSource(data)).source, await readFile(cert.lean, 'utf8'))
    const packet = JSON.parse(data)
    assert.equal(packet.version, 5)
    assert.equal(packet.mechanical.tick, 12)
    for (const change of [
      () => packet.mechanical.layers[0].nodes.pop(),
      () => packet.mechanical.tick++,
      () => packet.mechanical.substep--,
      () => (packet.mechanical.solids[0].velocityMmS[0] = '0; sorry'),
      () => (packet.version = 4),
      () => (packet.mechanical.solids[1].name = packet.mechanical.solids[0].name),
    ]) {
      change()
      await assert.rejects(contactSource(JSON.stringify(packet)))
      Object.assign(packet, JSON.parse(data))
    }
    if (process.env.TEST_LEAN) {
      packet.mechanical.layers[0].nodes[0].previousMm[0] += 0.01
      const result = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
      assert.equal(result.status, 'rejected', JSON.stringify(result))
      if (result.status === 'rejected') assert.equal(result.failedCheck, 'mechanical')
    }
    await assert.rejects(
      studio.call('simulate', { ...args, certificate: { ...filter, substep: 5 } }),
      /substep exceeds/,
    )
    await assert.rejects(
      studio.call('simulate', { ...args, certificate: { ...filter, carrier: 'lower' } }),
      /only tick/,
    )
  })

test('mechanical snapshots account for instantiated bodies and pendulum springs', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { parts, physics, ...base } = marble
  const scene = sceneSchema.parse({
    ...base,
    parts: { tray: parts.tray },
    prefabs: { piece: { parts: { ball: parts.marble }, bodies: { ball: physics.bodies.marble } } },
    instances: {
      left: { prefab: 'piece', position: [-14, 0, 0] },
      right: { prefab: 'piece', position: [14, 0, 0] },
    },
    physics: { backend: 'native', bodies: { tray: physics.bodies.tray } },
  })
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene,
    label: 'Prefab energy',
  })
  const args = {
    steps: 2,
    stride: 2,
    certificate: { tick: 1, mechanical: true as const, check: !!process.env.TEST_LEAN },
  }
  const cert = (await studio.call('simulate', { revision, ...args })).certificate!
  assert.equal(cert.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(cert))
  assert.equal(cert.solids, 2)
  assert.equal(cert.nodes, 0)
  const { mechanical } = JSON.parse(await readFile(cert.observations, 'utf8'))
  assert.deepEqual(mechanical.solids.map((s: { name: string }) => s.name).sort(), [
    'left_ball',
    'right_ball',
  ])
  const springs = await studio.call('replace', {
    base: revision,
    scene: sceneSchema.parse(wave),
    label: 'Spring energy',
  })
  const pendulum = (await studio.call('simulate', { revision: springs.revision, ...args })).certificate!
  assert.equal(
    pendulum.status,
    process.env.TEST_LEAN ? 'verified' : 'unchecked',
    JSON.stringify(pendulum),
  )
  assert.equal(pendulum.springs, 14)
  const packet = JSON.parse(await readFile(pendulum.observations, 'utf8'))
  assert.equal(packet.version, 8)
  assert.equal(pendulum.transferChecks, 7)
  assert.equal(pendulum.springChecks, 14)
  assert.equal(packet.mechanical.suspension.supports.length, 1)
})

for (const backend of ['native', 'rapier'] as const)
  test(
    backend +
      ' spring certificates recompute rotated mounts, slack cables and compression alongside fibers',
    async (t) => {
      const studio = openStudio()
      t.after(() => studio.close())
      const base = coastingBrush(backend, 1e-6)
      base.fibers!.fine.count = 4
      base.fibers!.coarse.count = 4
      const link = { a: 'mount', b: 'lower', anchorA: [2, -1, 3], anchorB: [-2, 3, 0], stiffness: 10 }
      const scene = sceneSchema.parse({
        ...base,
        parts: {
          ...base.parts,
          mount: {
            shape: 'box',
            dimensions: [5, 5, 5],
            position: [0, 0, 25],
            rotation: [35, 30, 15],
            material: 'rim',
          },
        },
        physics: {
          ...base.physics,
          substeps: 3,
          gravity: [230, -70, -9810],
          forces: [
            {
              target: 'lower',
              start: 1,
              end: 4,
              newtons: [0.02, -0.01, 0.03],
              at: { local: [1, 2, 3] },
            },
          ],
          bodies: { ...base.physics!.bodies, mount: { type: 'fixed', shape: 'box' } },
          springs: {
            compressed: { ...link, restLength: 40 },
            slack: { ...link, restLength: 50, tensionOnly: true },
            taut: { ...link, b: 'upper', restLength: 4, tensionOnly: true },
            pin: { ...link, a: 'upper', restLength: 0, mode: 'point' },
          },
        },
      })
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        scene,
        label: 'Loaded fibers',
      })
      const out = await studio.call('simulate', {
        revision,
        steps: 4,
        stride: 4,
        energy: true,
        certificate: { tick: 4, mechanical: true, check: !!process.env.TEST_LEAN },
      })
      const cert = out.certificate!
      assert.equal(cert.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(cert))
      assert.equal(cert.springs, 4)
      assert.equal(cert.springChecks, 6)
      assert.equal(cert.transferChecks, 2)
      assert.equal(cert.closingChecks, 4)
      assert.equal(cert.nodes, 16)
      const data = await readFile(cert.observations, 'utf8')
      const { mechanical: m } = JSON.parse(data)
      assert.ok(m.reading.springJ > 0)
      assert.equal(m.reading.springJ, out.frames.at(-1)!.energy!.springJ)
      assert.equal(out.frames.at(-1)!.springLoads!.slack, 0)
      for (const change of [
        (s: typeof m) => s.suspension.supports.pop(),
        (s: typeof m) => s.suspension.transfers.pop(),
        (s: typeof m) => (s.suspension.transfers[0].name = s.suspension.transfers[1].name),
        (s: typeof m) => (s.suspension.transfers[0].name = 'mount'),
        (s: typeof m) => (s.suspension.transfers[0].after.velocityMmS[0] = '0; sorry'),
        (s: typeof m) => (s.suspension.links[0].b = 'mount'),
        (s: typeof m) => (s.suspension.links[1].name = s.suspension.links[0].name),
        (s: typeof m) => (s.suspension.links[0].stiffness = -1),
        (s: typeof m) => (s.suspension.links[0].anchorA[0] = '0; sorry'),
      ]) {
        const bad = JSON.parse(data)
        change(bad.mechanical)
        await assert.rejects(contactSource(JSON.stringify(bad)))
      }
      await assert.rejects(
        contactSource(JSON.stringify({ ...JSON.parse(data), version: 5 })),
        /packet version/,
      )
      const prior = JSON.parse(data)
      delete prior.mechanical.suspension.transfers
      prior.version = 7
      const v7 = await contactSource(JSON.stringify(prior))
      assert.equal(v7.transferChecks, undefined)
      assert.equal(v7.springChecks, 6)
      prior.version = 6
      for (const l of prior.mechanical.suspension.links) delete l.solve
      assert.equal((await contactSource(JSON.stringify(prior))).springChecks, undefined)
      const missing = JSON.parse(data)
      delete missing.mechanical.suspension.links[0].solve
      await assert.rejects(contactSource(JSON.stringify(missing)), /equations/)
      if (process.env.TEST_LEAN) {
        // The spring law and final energy are unchanged. Only the momentum
        // check can detect an impulse that never reached the body.
        for (const field of ['velocityMmS', 'spinRadS']) {
          const bad = JSON.parse(data)
          const body = bad.mechanical.suspension.transfers[0]
          assert.notDeepEqual(body.before[field], body.after[field])
          body.after[field] = body.before[field]
          const result = await checkContactSource((await contactSource(JSON.stringify(bad))).source)
          assert.equal(result.status, 'rejected', JSON.stringify(result))
          if (result.status === 'rejected') {
            assert.equal(result.failedCheck, 'transfer')
            assert.equal(result.failedSample, 0)
          }
        }
        // Change the damping and velocity together to preserve the exact
        // constitutive impulse up to roundoff. The anchor speed must fail.
        const altered = JSON.parse(data)
        const l = altered.mechanical.suspension.links[0]
        l.solve.damping = altered.mechanical.dt * l.stiffness
        l.solve.axes[0].closingMmS /= 2
        const check = await checkContactSource((await contactSource(JSON.stringify(altered))).source)
        assert.equal(check.status, 'rejected', JSON.stringify(check))
        if (check.status === 'rejected') assert.equal(check.failedCheck, 'closing')
        const noTorque = JSON.parse(data)
        const moving = noTorque.mechanical.suspension.transfers.find(
          (b: { name: string }) => b.name === 'lower',
        )
        moving.torqueNmm = [0, 0, 0]
        const drift = await checkContactSource((await contactSource(JSON.stringify(noTorque))).source)
        assert.equal(drift.status, 'rejected', JSON.stringify(drift))
        if (drift.status === 'rejected') assert.equal(drift.failedCheck, 'transfer')
        for (const field of ['damping', 'impulseKgMmS', 'closingMmS']) {
          const bad = JSON.parse(data)
          const solve = bad.mechanical.suspension.links[0].solve
          if (field === 'damping') solve.damping += 100
          else solve.axes[0][field] += 0.05
          const result = await checkContactSource((await contactSource(JSON.stringify(bad))).source)
          assert.equal(result.status, 'rejected', JSON.stringify(result))
          if (result.status === 'rejected') assert.equal(result.failedCheck, 'spring')
        }
        for (const change of [
          (s: typeof m) =>
            (s.suspension.links.find((l: { name: string }) => l.name === 'slack').tensionOnly = false),
          (s: typeof m) => (s.suspension.supports[0].orientation = [0, 0, 0, 1]),
          (s: typeof m) => (s.suspension.links[0].anchorB[0] += 0.05),
        ]) {
          const bad = JSON.parse(data)
          change(bad.mechanical)
          const result = await checkContactSource((await contactSource(JSON.stringify(bad))).source)
          assert.equal(result.status, 'rejected', JSON.stringify(result))
          if (result.status === 'rejected') assert.equal(result.failedCheck, 'mechanical')
        }
      }
    },
  )

test('mixed spring laws verify on both backends and reject a substituted integrator', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  let base = (await studio.call('inspect', {})).revision
  for (const backend of ['native', 'rapier'] as const) {
    const scene = sceneSchema.parse(wave)
    scene.physics!.backend = backend
    const first = Object.values(scene.physics!.springs!)[0]
    first.integrator = 'symplectic'
    first.stiffness = 100
    first.damping = 0
    first.restLength -= 1
    const { revision } = await studio.call('replace', { base, label: 'Mixed spring laws', scene })
    base = revision
    const result = await studio.call('simulate', {
      revision,
      steps: 2,
      stride: 2,
      certificate: { tick: 2, mechanical: true, check: !!process.env.TEST_LEAN },
    })
    const cert = result.certificate!
    assert.equal(cert.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(cert))
    const packet = JSON.parse(await readFile(cert.observations, 'utf8'))
    assert.equal(packet.version, 9)
    packet.version = 8
    await assert.rejects(contactSource(JSON.stringify(packet)), /version/)
    delete packet.mechanical.suspension.links.find((l: { integrator?: string }) => l.integrator)
      .integrator
    if (process.env.TEST_LEAN) {
      const bad = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
      assert.equal(bad.status, 'rejected', JSON.stringify(bad))
      if (bad.status === 'rejected') assert.equal(bad.failedCheck, 'spring')
    }
  }
})

for (const backend of ['native', 'rapier'] as const)
  test(backend + ' bend energy is reconstructed from pairs across certificate groups', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const scene = brushScene(backend)
    delete scene.animation
    scene.physics!.bodies = {}
    scene.physics!.strandNodeMassKg = 0.001
    scene.parts!.carriage.rotation = [0, 90, 0]
    scene.fibers!.pile.count = 17
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      scene,
      label: 'Horizontal bristles',
    })
    const result = await studio.call('simulate', {
      revision,
      steps: 12,
      stride: 12,
      certificate: { tick: 11, mechanical: true, check: !!process.env.TEST_LEAN },
    })
    const cert = result.certificate!
    assert.equal(cert.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(cert))
    const data = await readFile(cert.observations, 'utf8')
    const packet = JSON.parse(data)
    assert.equal(packet.version, 10)
    const layer = packet.mechanical.layers[0]
    assert.equal(layer.bending.fractions.length, 17)
    assert.ok(layer.bending.fractions.every((f: number) => f > 0.5 && f < 0.6))
    const hz = layer.bending.hz
    for (const alter of [
      (p: typeof packet) => (p.version = 5),
      (p: typeof packet) => p.mechanical.layers[0].bending.fractions.pop(),
      (p: typeof packet) => (p.mechanical.layers[0].bending.fractions[0] = 2),
    ]) {
      const bad = JSON.parse(data)
      alter(bad)
      await assert.rejects(contactSource(JSON.stringify(bad)))
    }
    if (process.env.TEST_LEAN) {
      for (const update of [
        () => (layer.bending.hz = hz * 2),
        () => {
          layer.bending.hz = hz
          layer.bending.fractions[16] = 0
        },
      ]) {
        update()
        const check = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
        assert.equal(check.status, 'rejected', JSON.stringify(check))
        if (check.status === 'rejected') assert.equal(check.failedCheck, 'mechanical')
      }
    }
  })

test('rigid formulas check every selected point with independent mass and velocity dimensions', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Rigid formulas',
    scene: sceneSchema.parse(stress),
  })
  const check = !!process.env.TEST_LEAN
  const run = (expression: string) =>
    studio.call('simulate', {
      revision,
      steps: 3,
      certificate: {
        tick: 3,
        check,
        formulas: [
          {
            name: 'project',
            expression: 'after.n == after.x * normal.x + after.y * normal.y + after.z * normal.z',
          },
          { name: 'separate', expression: 'after.n >= -0.00001 * mm_s' },
          { name: 'load', expression },
        ],
      },
    })
  await assert.rejects(run('impulse.n <= before.n'), /Incompatible units/)
  await assert.rejects(run('after.u == 0'), /impact field/)
  await assert.rejects(run('kg > 0'), /observed/)
  const out = await run('impulse.n < exact(121.00) * kg * mm_s')
  const cert = out.certificate!
  assert.equal(cert.status, check ? 'verified' : 'unchecked', JSON.stringify(cert))
  assert.deepEqual(cert.formulaChecks?.[2], { name: 'load', massPower: 1, velocityPower: 1 })
  assert.equal(cert.points, 5)
  const text = await readFile(cert.observations, 'utf8')
  const packet = JSON.parse(text)
  assert.equal(packet.version, 15)
  const { source } = await contactSource(text)
  assert.equal(source, await readFile(cert.lean, 'utf8'))
  assert.equal(source.match(/theorem rigidFormula/g)?.length, 15)
  await assert.rejects(contactSource(JSON.stringify({ ...packet, version: 14 })), /version/)
  await assert.rejects(
    contactSource(JSON.stringify({ ...packet, samples: Array(86).fill(packet.samples[0]) })),
    /256 formula/,
  )
  const other = structuredClone(packet.samples[0])
  other.pair.reverse()
  other.before[0] = 2
  await assert.rejects(
    contactSource(JSON.stringify({ ...packet, samples: [...packet.samples, other] })),
    /Duplicate contact observation/,
  )
  assert.deepEqual(cert.formulaViolations, [])
  const failed = (await run('impulse.n < 120 * kg * mm_s')).certificate!
  assert.equal(failed.status, check ? 'rejected' : 'unchecked', JSON.stringify(failed))
  const miss = failed.formulaViolations?.[0]
  assert.ok(miss)
  assert.equal(miss.name, 'load')
  assert.equal(miss.sample, 3)
  assert.equal(miss.right, '120')
  assert.equal(miss.operator, '<')
  assert.ok(Number(miss.difference) > 0.05 && Number(miss.difference) < 0.07)
  assert.equal(miss.count, 1)
  const replay = await contactSource(await readFile(failed.observations, 'utf8'))
  assert.deepEqual(replay.formulaViolations, failed.formulaViolations)
  const multi = structuredClone(packet)
  multi.filter.formulas = [
    { name: 'strict', expression: 'before.x < before.x' },
    { name: 'negative', expression: '-abs(impulse.n) >= 0' },
    { name: 'small', expression: 'after.x - after.x > exact(0.0000001) * mm_s' },
  ]
  const { formulaViolations } = await contactSource(JSON.stringify(multi))
  assert.ok(formulaViolations)
  assert.deepEqual(formulaViolations[0], {
    name: 'strict',
    operator: '<',
    sample: 0,
    count: 5,
    left: String(packet.samples[0].before[0]),
    right: String(packet.samples[0].before[0]),
    difference: '0',
  })
  assert.equal(formulaViolations[1].sample, 3)
  assert.ok(formulaViolations[1].count > 1)
  assert.equal(formulaViolations[1].difference, '-' + miss.left)
  assert.equal(formulaViolations[2].difference, '-0.0000001')
  const saved = diagnoseImpact(text)
  assert.equal(saved.observationsSha256, cert.sha256)
  assert.deepEqual(saved.formulaViolations, [])
  const revised = diagnoseImpact(text, multi.filter.formulas)
  assert.equal(revised.status, 'unchecked')
  assert.equal(revised.points, 5)
  assert.deepEqual(revised.formulaViolations, formulaViolations)
  const cli = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'tools/check-contacts.ts',
      '--diagnose',
      cert.observations,
      JSON.stringify(multi.filter.formulas),
    ],
    { encoding: 'utf8' },
  )
  assert.equal(cli.status, 0, cli.stderr)
  assert.deepEqual(JSON.parse(cli.stdout), revised)
  assert.equal(await readFile(cert.observations, 'utf8'), text)
  assert.throws(
    () => diagnoseImpact(text, [{ name: 'bad', expression: 'kg == after.n' }]),
    /Incompatible units/,
  )
  assert.throws(() => diagnoseImpact(text, []))
  assert.throws(
    () => diagnoseImpact(JSON.stringify({ ...packet, version: 14 }), multi.filter.formulas),
    /version/,
  )
  const many = {
    ...packet,
    samples: Array.from({ length: 86 }, (_, point) => ({ ...packet.samples[0], point })),
    filter: { tick: 3 },
    version: 1,
  }
  assert.throws(() => diagnoseImpact(JSON.stringify(many)), /Supply formulas/)
  assert.throws(() => diagnoseImpact(JSON.stringify(many), multi.filter.formulas), /256 formula/)
  const above = diagnoseImpact(JSON.stringify(many), [{ name: 'zero', expression: 'mu - mu > 0' }])
  assert.equal(above.formulaViolations[0].count, 86)
  if (!check) return
  // Deliberately contradict both possible Lean verdicts.
  for (const inconsistent of [
    { ...replay, formulaViolations: [] },
    { ...(await contactSource(text)), formulaViolations: [miss] },
  ]) {
    const result = await checkContactPacket(inconsistent)
    assert.equal(result.status, 'error')
    if (result.status === 'error') assert.match(result.message, /disagrees with Lean/)
  }
  if (failed.status === 'rejected') {
    assert.equal(failed.failedCheck, 'formula')
    assert.equal(failed.failedSample, 3)
    assert.equal(failed.failedFormulaIndex, 2)
    assert.equal(failed.failedFormula, 'load')
    assert.deepEqual(packet.samples[failed.failedSample].pair, ['left', 'middle'])
  }
  const filtered = await studio.call('simulate', {
    revision,
    steps: 3,
    certificate: {
      tick: 3,
      pair: ['middle', 'right'],
      formulas: [{ name: 'load', expression: 'impulse.n < 120 * kg * mm_s' }],
      check,
    },
  })
  assert.equal(filtered.certificate!.status, 'verified')
})

for (const shape of ['sphere', 'box', 'cylinder'] as const) {
  test('inertia replay verifies a spinning ' + shape + ' against its collider properties', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const scene = sceneSchema.parse(graze)
    Object.assign(scene.parts!.left, {
      shape,
      dimensions: shape === 'sphere' ? [4, 4, 4] : [4, 4, 6],
      position: [0, 0, 2],
      rotation: [24, 16, 35],
    })
    Object.assign(scene.parts!.right, { shape: 'box', dimensions: [100, 100, 2], position: [0, 0, -1] })
    Object.assign(scene.physics!.bodies.left, {
      shape,
      velocity: [14, 5, -60],
      angularVelocity: [2, 3, 5],
      mass: 2.5,
      friction: 0.2,
      restitution: 0.3,
      ccd: false,
    })
    Object.assign(scene.physics!.bodies.right, { shape: 'box', friction: 0.2, restitution: 0.3 })
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Spin ' + shape,
      scene,
    })
    const check = !!process.env.TEST_LEAN
    const args = { steps: 1, revision }
    const out = await studio.call('simulate', {
      ...args,
      certificate: {
        tick: 1,
        balances: 'inertia',
        formulas: [{ name: 'compressive', expression: 'impulse.n >= 0' }],
        check,
      },
    })
    assert.deepEqual(out.frames, (await studio.call('simulate', args)).frames)
    const cert = out.certificate!
    assert.equal(cert.status, check ? 'verified' : 'unchecked', JSON.stringify(cert))
    assert.equal(cert.inertiaChecks, 1)
    const text = await readFile(cert.observations, 'utf8')
    const packet = JSON.parse(text)
    assert.equal(packet.version, 16)
    assert.equal((await contactSource(text)).source, await readFile(cert.lean, 'utf8'))
    const side = packet.samples[0].pair.indexOf('left')
    const end = packet.samples[0].ends[side]
    assert.equal(end.inertia.mass, 2.5)
    assert.equal(end.inertia.shape, shape)
    for (const [i, x] of scene.parts!.left.dimensions.entries())
      assert.ok(Math.abs(end.inertia.dimensions[i] - x) < 1e-12)
    assert.ok(Math.hypot(...end.after.angular) > 0)
    delete end.inertia
    await assert.rejects(contactSource(JSON.stringify(packet)), /contact inertia/)
    if (!check) return
    for (const field of ['momentum', 'angular', 'dimensions', 'orientation']) {
      const altered = JSON.parse(text)
      for (const sample of altered.samples) {
        const body = sample.ends[side]
        if (field === 'momentum' || field === 'angular') {
          body.before[field][1] += 100
          body.after[field][1] += 100
        } else if (field === 'dimensions') body.inertia.dimensions[0] *= 3
        else body.inertia.orientation = shape === 'sphere' ? [0, 0, 0, 0] : [0, 0, 0, 1]
      }
      const replay = await contactSource(JSON.stringify(altered))
      const result = await checkContactSource(replay.source, replay.formulaChecks)
      assert.equal(result.status, 'rejected', JSON.stringify({ field, result }))
      if (result.status === 'rejected') {
        assert.equal(result.failedCheck, 'inertia')
        assert.equal(result.failedEndpoint, side)
      }
    }
  })
}

test('inertia replay binds collider properties across subdivisions', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Coupled inertias',
    scene: sceneSchema.parse(stress),
  })
  const cert = (
    await studio.call('simulate', {
      revision,
      steps: 3,
      certificate: { tick: 3, balances: 'inertia', check: !!process.env.TEST_LEAN },
    })
  ).certificate!
  assert.equal(cert.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(cert))
  assert.equal(cert.inertiaChecks, 9)
  const data = JSON.parse(await readFile(cert.observations, 'utf8'))
  if (process.env.TEST_LEAN) {
    // This central collision has no spin. A bias in angular momentum
    // cancels in the impulse balance and contributes no kinetic energy.
    const biased = structuredClone(data)
    for (const sample of biased.samples)
      for (const end of sample.ends) {
        end.before.angular[0] += 5
        end.after.angular[0] += 5
      }
    const replay = async () => checkContactSource((await contactSource(JSON.stringify(biased))).source)
    const result = await replay()
    assert.equal(result.status, 'rejected')
    if (result.status === 'rejected') assert.equal(result.failedCheck, 'inertia')
    biased.version = 2
    biased.filter.balances = true
    for (const sample of biased.samples) for (const end of sample.ends) delete end.inertia
    assert.equal((await replay()).status, 'verified')
  }
  data.samples[0].ends[0].inertia.mass *= 2
  await assert.rejects(contactSource(JSON.stringify(data)), /Inconsistent collider properties/)
})

test('review_impact binds prior evidence, keeps filters and forks a replayable candidate', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: sceneSchema.parse(graze),
    label: 'Saved glancing impact',
  })
  const original = (
    await studio.call('simulate', {
      steps: 1,
      certificate: { tick: 1, materials: true, sweeps: true, balances: 'inertia' },
    })
  ).certificate!
  const before = await readFile(original.observations, 'utf8')
  const next = await studio.call('replace', {
    base: revision,
    scene: sceneSchema.parse(stress),
    label: 'Different scene',
  })
  const input = {
    packetId: original.packetId,
    sha256: original.sha256,
    formulas: [{ name: 'load', expression: 'impulse.n < 0' }],
    check: !!process.env.TEST_LEAN,
  }
  await assert.rejects(studio.call('review_impact', { ...input, packetId: '../' + input.packetId }))
  await assert.rejects(
    studio.call('review_impact', { ...input, sha256: '0'.repeat(64) }),
    /SHA-256 mismatch/,
  )
  const strict = await studio.call('review_impact', input)
  assert.equal(strict.certificate.revision, revision)
  assert.equal(strict.certificate.status, input.check ? 'rejected' : 'unchecked')
  assert.equal(strict.certificate.formulaViolations?.[0].name, 'load')
  assert.deepEqual(strict.review.parent, {
    packetId: original.packetId,
    sha256: original.sha256,
    formulas: [],
  })
  assert.notEqual(strict.certificate.sha256, original.sha256)
  assert.notEqual(strict.certificate.packetId, original.packetId)
  const { packetId, sha256: digest } = strict.certificate
  const followup = {
    packetId,
    sha256: digest,
    formulas: [{ name: 'compressive', expression: 'impulse.n >= 0' }],
  }
  await assert.rejects(
    studio.call('review_impact', { ...followup, formulas: input.formulas }),
    /distinct/,
  )
  const appended = await studio.call('review_impact', { ...followup, check: false })
  assert.deepEqual(appended.review.candidate.formulas, [...input.formulas, ...followup.formulas])
  assert.equal(appended.certificate.formulaViolations?.[0].name, 'load')
  const replacement = await studio.call('review_impact', {
    ...followup,
    mode: 'replace',
    ...(input.check ? {} : { check: false }),
  })
  const { certificate, review, manifest } = replacement
  assert.equal(certificate.status, input.check ? 'verified' : 'unchecked', JSON.stringify(certificate))
  assert.deepEqual(JSON.parse(await readFile(manifest, 'utf8')), review)
  assert.deepEqual(review.parent.formulas, input.formulas)
  assert.deepEqual(review.candidate.formulas, followup.formulas)
  assert.equal(review.candidate.sha256, certificate.sha256)
  const derived = JSON.parse(await readFile(certificate.observations, 'utf8'))
  delete derived.filter.formulas
  assert.deepEqual(derived, JSON.parse(before))
  assert.equal(await readFile(original.observations, 'utf8'), before)
  assert.equal((await studio.call('inspect', {})).revision, next.revision)
  if (input.check) {
    const replay = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'tools/check-contacts.ts',
        certificate.observations,
        certificate.sha256,
        'examples/glancing.json',
      ],
      { encoding: 'utf8' },
    )
    assert.equal(replay.status, 0, replay.stderr)
    assert.equal(JSON.parse(replay.stdout).sceneReplayed, true)
  }
})

test('rotation-constrained carriers verify every layer and reject a balanced free-axis forgery', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  for (const axis of ['locked', 'x', 'y', 'z'] as const) {
    const scene = coastingBrush('native', 1e-6)
    const carrier = scene.physics!.bodies.lower
    assert.ok(carrier.type === 'dynamic')
    carrier.rotationAxis = axis
    scene.parts!.lower.rotation = [3, 2, 5]
    scene.fibers!.extra = { ...scene.fibers!.coarse, seed: 454, count: 21 }
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Carrier rotation ' + axis,
      scene,
    })
    const args = { revision, steps: 25, stride: 25 }
    const run = await studio.call('simulate', {
      ...args,
      certificate: { carrier: 'lower', tick: 20, check: !!process.env.TEST_LEAN },
    })
    assert.deepEqual(run.frames, (await studio.call('simulate', args)).frames)
    const cert = run.certificate!
    assert.equal(cert.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(cert))
    assert.equal(cert.reactionChecks, 2)
    assert.deepEqual(cert.layers, ['coarse', 'extra'])
    const data = await readFile(cert.observations, 'utf8')
    const packet = JSON.parse(data)
    assert.equal(packet.version, 22)
    const { samples, dt, rotationAxis } = packet.carrier
    assert.equal(rotationAxis, axis)
    for (const s of samples) {
      assert.ok(Math.hypot(...s.reactionKgMm2S) > 1e-6)
      if (axis === 'locked') {
        for (let i = 0; i < 3; i++) {
          const torque = s.loads[0].torqueNmm[i] + s.loads[1].torqueNmm[i]
          assert.ok(Math.abs(s.reactionKgMm2S[i] + 1000 * dt * torque) < 1e-10)
        }
      } else assert.equal(s.reactionKgMm2S['xyz'.indexOf(axis)], 0)
    }
    delete samples[1].reactionKgMm2S
    await assert.rejects(contactSource(JSON.stringify(packet)), /reaction/)
    if (axis !== 'x' || !process.env.TEST_LEAN) continue
    for (const change of ['missingMoment', 'freeAxis', 'orientation']) {
      const altered = JSON.parse(data)
      const sample = altered.carrier.samples[1]
      if (change === 'missingMoment') sample.reactionKgMm2S[1] += 0.1
      else if (change === 'freeAxis') {
        sample.loads[0].torqueNmm[0] += 0.01
        sample.reactionKgMm2S[0] -= 0.01 * dt * 1000
      } else sample.after.orientation = sample.after.orientation.map((v: number) => -v)
      const verdict = await checkContactPacket(await contactSource(JSON.stringify(altered)))
      assert.ok(verdict.status === 'rejected', JSON.stringify(verdict))
      assert.equal(verdict.failedCheck, 'carrier')
      assert.equal(verdict.failedSample, 1)
    }
  }
})
