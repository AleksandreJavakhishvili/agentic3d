import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { evaluate, openPhysics, openStudio, sceneSchema, type RayQuery } from '../src/sdk.js'
import { crossingScene } from '../examples/fiber-crossing.js'
import { readFile } from 'node:fs/promises'
import { verifyOfflineWin } from './offline-win.js'
import { replay } from '../src/game/session.js'
import arcade from '../examples/sun-arcade.json' with { type: 'json' }
import recording from '../examples/replays/sun-arcade.json' with { type: 'json' }
import source from '../examples/glancing.json' with { type: 'json' }

import twin from '../examples/twin-impact.json' with { type: 'json' }
import counterweight from '../examples/counterweight.json' with { type: 'json' }
import { contactCertificate, checkContactSource, contactSource } from '../src/physics/certificate.js'

function gate(backend = 'native', x = 0) {
  const part = (shape: string, position: number[], dimensions: number[]) => ({
    shape,
    position,
    dimensions,
    material: 'blue',
  })
  return {
    ...source,
    parts: {
      arch: part('box', [0, 0, 7], [10, 2, 2]),
      east: { ...part('cylinder', [4, 0, -4], [2, 2, 6]), parent: 'arch' },
      west: { ...part('box', [-4, 0, -4], [2, 2, 6]), parent: 'arch' },
      ball: part('sphere', [x, -6, 2], [2, 2, 2]),
    },
    physics: {
      backend,
      gravity: [0, 0, 0],
      dt: 1 / 120,
      bodies: {
        arch: { type: 'fixed', shape: 'box', compound: { east: 'cylinder', west: 'box' } },
        ball: { ...source.physics.bodies.left, velocity: [0, 60, 0] },
      },
    },
  }
}
const ray: RayQuery = { origin: [4, -6, 2], direction: [0, 1, 0], maxDistance: 20 }
for (const backend of ['native', 'rapier']) {
  test(backend + ' compound opening, child surfaces, exclusions and live filters', async (t) => {
    const frame = evaluate(gate(backend))
    const w = await openPhysics(frame)
    t.after(() => w.free())
    assert.equal(w.colliderParts('arch').length, 3)
    assert.throws(() => w.enable('east', false), /Unknown physics body/)
    assert.equal(w.castRays([{ ...ray, from: 'ball', origin: [0, 0, 0] }])[0], null)
    const [hit] = w.castRays([ray])
    assert.equal(hit?.body, 'arch')
    assert.equal(hit?.part, 'east')
    assert.equal(hit?.distance, 5)
    assert.equal(w.castRays([{ ...ray, exclude: ['arch'] }])[0], null)
    const [sweep] = w.castShapes([{ ...ray, shape: { type: 'sphere', radius: 1 } }])
    assert.equal(sweep?.part, 'east')
    assert.ok(Math.abs(sweep!.distance - 4) < 1e-5)
    w.enable('arch', false)
    assert.equal(w.castRays([ray])[0], null)
    w.enable('arch', true)
    const fromBall = { ...ray, from: 'ball', origin: [4, 0, 0] as [number, number, number] }
    w.setCollisions('arch', [])
    assert.equal(w.castRays([fromBall])[0], null)
    w.setCollisions('arch')
    assert.equal(w.castRays([fromBall])[0]?.part, 'east')
    for (let i = 0; i < 24; i++) {
      w.step()
      assert.deepEqual(w.contacts(), [])
    }
    assert.ok(w.motion('ball').centerMm[1] > 5)
    assert.deepEqual(Object.keys(w.transforms()).sort(), ['arch', 'ball'])
    assert.deepEqual(Object.keys(frame.scene.physics!.bodies).sort(), ['arch', 'ball'])
  })
  test(backend + ' hits report the root and a reverse sweep identifies the source member', async (t) => {
    const w = await openPhysics(evaluate(gate(backend, -4)))
    t.after(() => w.free())
    const [reverse] = w.castShapes([{ from: 'arch', direction: [0, -1, 0], maxDistance: 20 }])
    assert.equal(reverse?.sourcePart, 'west')
    assert.equal(reverse?.body, 'ball')
    for (const from of ['arch', 'ball']) {
      const {
        castHits: [hit],
      } = w.castReport([
        { from, verify: true, direction: [0, from === 'arch' ? -1 : 1, 0], maxDistance: 20 },
      ])
      assert.ok(hit?.order?.status === 'first')
      assert.equal(hit.order.others, 2)
      assert.equal(from === 'arch' ? hit.sourcePart : hit.part, 'west')
    }
    for (const from of ['arch', 'ball']) {
      const [check] = w.castReport([
        { from, verify: true, direction: [0, from === 'arch' ? -1 : 1, 0], maxDistance: 3.9 },
      ]).castMisses!
      assert.ok(check?.status === 'separated')
      assert.equal(check.pairs, 3)
      assert.equal(from === 'arch' ? check.sourcePart : check.part, 'west')
      assert.ok(Math.abs(check.gapMm - 0.1) < 1e-8)
    }
    let impact
    for (let i = 0; i < 14; i++) {
      impact = w.step(backend === 'native' ? ['arch', 'ball'] : undefined)
      if (w.contacts().length) break
    }
    assert.deepEqual(w.contacts(), [['arch', 'ball']])
    if (backend === 'native') assert.ok(Math.abs(impact!.seconds - 4 / 60) < 1e-7)
    w.enable('arch', false)
    assert.deepEqual(w.contacts(), [])
  })
  test(backend + ' compound sensor coalesces simultaneous entries and exits', async (t) => {
    const scene = gate(backend, -4)
    scene.parts.east.position = [-4, 0, -4]
    Object.assign(scene.physics.bodies.arch, { sensor: true })
    const w = await openPhysics(evaluate(scene))
    t.after(() => w.free())
    const events = []
    for (let i = 0; i < 24; i++) {
      w.step()
      events.push(...w.sensorState()!.events)
    }
    assert.deepEqual(
      events.map((e) => [e.phase, e.sensor, e.other]),
      [
        ['begin', 'arch', 'ball'],
        ['end', 'arch', 'ball'],
      ],
    )
  })
  test(backend + ' translating compound carries its colliders through the player', async (t) => {
    const scene = gate(backend, 4)
    scene.physics.bodies.arch.type = 'kinematic'
    scene.physics.bodies.ball.velocity = [0, 0, 0]
    const w = await openPhysics(
      evaluate({
        ...scene,
        animation: {
          duration: 1,
          tracks: [
            {
              target: 'parts.arch.position',
              keys: [
                { time: 0, value: [0, 0, 7] },
                { time: 1, value: [0, -12, 7] },
              ],
            },
          ],
        },
      }),
    )
    t.after(() => w.free())
    let contact = false
    for (let i = 0; i < 60; i++) {
      w.step()
      contact ||= w.contacts().some(([a, b]) => a === 'arch' && b === 'ball')
    }
    assert.ok(contact)
    assert.ok(w.motion('ball').centerMm[1] < -7)
  })
}
test('reject independent bodies, unrelated parts and animated member poses', () => {
  const duplicate = gate()
  Object.assign(duplicate.physics.bodies, { east: { type: 'fixed', shape: 'box' } })
  assert.throws(() => evaluate(duplicate), /unused rigid child/)
  const unrelated = gate()
  unrelated.parts.east.parent = 'ball'
  assert.throws(() => evaluate(unrelated), /rigid descendant/)
  assert.throws(
    () =>
      evaluate({
        ...gate(),
        animation: {
          duration: 1,
          tracks: [
            {
              target: 'parts.east.position',
              keys: [
                { time: 0, value: [0, 0, 0] },
                { time: 1, value: [1, 0, 0] },
              ],
            },
          ],
        },
      }),
    /rigid descendant/,
  )
})

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' Sun Arcade uses both posts of each prefab in navigation and game rules',
    async (t) => {
      const frame = evaluate({ ...arcade, physics: { ...arcade.physics, backend } })
      const straight = await replay(frame, [{ x: 1, y: 0, ticks: 600 }])
      assert.equal(straight.status, 'lost')
      assert.ok(straight.events.some((e) => e.type === 'contact' && e.entity === 'gate1_bridge'))
      const studio = openStudio()
      t.after(() => studio.close())
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        scene: frame.scene,
        label: 'Sun Arcade',
      })
      const route = await studio.call('navigate_game', {
        revision,
        floor: 'deck',
        target: [50, 0],
        timing: {},
      })
      assert.deepEqual(route.replay, recording)
      assert.ok(route.timing?.verified)
      const win = await replay(frame, recording.inputs)
      assert.equal(win.status, 'won')
      assert.equal(win.ticks, 560)
    },
  )
}
test('Sun Arcade clears both compound arches offline', { skip: !process.env.TEST_CHROME }, async (t) => {
  await verifyOfflineWin(t, evaluate(arcade), recording)
})

test('fiber certificates select the physical member without conflating it with its root', async (t) => {
  const scene = crossingScene('native', 'sphere', [-14, 5, 9], false, [960, 0, 0], true)
  const part = scene.parts!.shoe
  scene.parts!.tip = { ...part, parent: 'shoe', position: [0, 0, -10] }
  scene.physics!.bodies.shoe = {
    type: 'kinematic',
    shape: 'sphere',
    compound: { tip: 'sphere' },
    friction: 0.5,
    restitution: 0,
  }
  const frame = evaluate({
    ...scene,
    animation: {
      duration: 1,
      tracks: [
        {
          target: 'parts.shoe.position',
          keys: [
            { time: 0, value: [-14, 5, 19] },
            { time: 1, value: [946, 5, 19] },
          ],
        },
      ],
    },
  })
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: frame.scene,
    label: 'Compound tip',
  })
  for (const body of ['shoe', 'tip']) {
    const result = await studio.call('simulate', {
      revision,
      steps: 1,
      certificate: {
        fiber: { entity: 'brush', body, link: 1 },
        tick: 1,
        check: !!process.env.TEST_LEAN,
      },
    })
    const packet = JSON.parse(await readFile(result.certificate!.observations, 'utf8'))
    assert.equal(packet.fiber.body, body)
    assert.equal(!!packet.fiber.entry, body === 'tip')
    if (process.env.TEST_LEAN) assert.equal(result.certificate!.status, 'verified')
  }
})

function dumbbell(backend: string, y = 0) {
  const cube = { shape: 'box', dimensions: [2, 2, 2], material: 'blue' }
  return {
    ...source,
    parts: {
      root: { ...cube, position: [0, 0, 0] },
      end: { ...cube, parent: 'root', position: [6, y, 0] },
    },
    physics: {
      backend,
      gravity: [0, 0, 0],
      dt: 1 / 120,
      bodies: {
        root: { type: 'dynamic', shape: 'box', mass: 2, compound: { end: 'box' } },
      },
    },
  }
}
function closeTo(actual: number, expected: number, epsilon = 1e-5) {
  assert.ok(Math.abs(actual - expected) < epsilon, actual + ' vs ' + expected)
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' timed cast uses the instantaneous velocity of each compound member', async (t) => {
    const scene = dumbbell(backend)
    Object.assign(scene.physics.bodies.root, { angularVelocity: [0, 0, 1] })
    const w = await openPhysics(evaluate(scene))
    t.after(() => w.free())
    const { castHits } = w.castReport(
      [0, 6].map((x) => ({
        origin: [x, 5, 0],
        direction: [0, -1, 0],
        maxDistance: 8,
        durationSeconds: 1,
        shape: { type: 'sphere', radius: 1 },
        verify: true,
      })),
    )
    for (const [i, hit] of castHits.entries()) {
      assert.equal(hit?.body, 'root')
      assert.equal(hit.part, i ? 'end' : undefined)
      closeTo(hit.timeSeconds!, 3 / (i ? 11 : 5))
      closeTo(hit.point![1], 1 + (i ? 3 : -3) * hit.timeSeconds!)
      assert.equal(hit.order?.status, 'first')
    }
  })

  test(backend + ' one center, one angular response and one energy contribution', async (t) => {
    const w = await openPhysics(evaluate(dumbbell(backend)), { energy: true })
    t.after(() => w.free())
    const mass = w.compoundMass('root')!
    assert.deepEqual(mass.centerLocalMm, [3, 0, 0])
    closeTo(mass.inertiaKgMm2[8], 58 / 3)
    assert.deepEqual(w.dynamicCenter('root').toArray(), [3, 0, 0])
    w.impulse('root', [0, 2, 0], { local: [3, 0, 0] })
    const omega = 18 / 58
    closeTo(w.motion('root').spinRadS[2], omega)
    closeTo(w.motion('root').velocityMmS[1], 1)
    for (let i = 0; i < 120; i++) w.step()
    closeTo(w.energy()!.rigidKineticJ * 1e6, 1 + 3 * omega, backend === 'rapier' ? 0.001 : 1e-10)
    const state = w.motion('root')
    closeTo(state.centerMm[1], 1, 0.0001)
    const x = 3 + 3 * Math.cos(omega),
      y = 1 + 3 * Math.sin(omega)
    const ray: RayQuery = { origin: [x, y, 4], direction: [0, 0, -1], maxDistance: 8 }
    assert.equal(w.castRays([ray])[0]?.part, 'end')
    w.enable('root', false)
    assert.equal(w.castRays([ray])[0], null)
    w.enable('root', true)
    w.reset('root')
    assert.equal(w.castRays([ray])[0], null)
    assert.equal(w.castRays([{ ...ray, origin: [6, 0, 4] }])[0]?.part, 'end')
    closeTo(w.motion('root').spinRadS[2], 0)
  })
  test(backend + ' asymmetric mass distribution couples angular axes', async (t) => {
    const w = await openPhysics(evaluate(dumbbell(backend, 6)))
    t.after(() => w.free())
    // Ixx = Iyy = 58/3, Ixy = -18. A unit Z impulse at Y=1 gives torque along X.
    closeTo(w.compoundMass('root')!.inertiaKgMm2[1], -18)
    w.impulse('root', [0, 0, 1], { local: [0, 1, 0] })
    const spin = w.motion('root').spinRadS
    closeTo(spin[0], (3 / 4 + 3 / 112) / 2)
    closeTo(spin[1], (3 / 4 - 3 / 112) / 2)
  })
  test(backend + ' collision on a child rotates the entire dynamic assembly', async (t) => {
    const scene = dumbbell(backend)
    Object.assign(scene.parts, { ball: { ...source.parts.left, position: [6, -5, 0] } })
    Object.assign(scene.physics.bodies, {
      ball: { type: 'dynamic', shape: 'sphere', velocity: [0, 40, 0] },
    })
    const w = await openPhysics(evaluate(scene))
    t.after(() => w.free())
    let hit = false
    for (let i = 0; i < 20; i++) {
      w.step()
      for (const pair of w.contacts()) {
        assert.deepEqual(pair, ['ball', 'root'])
        hit = true
      }
    }
    assert.ok(hit)
    assert.ok(w.motion('root').spinRadS[2] > 0)
    closeTo(w.motion('ball').velocityMmS[1] + 2 * w.motion('root').velocityMmS[1], 40, 0.001)
  })
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' overlapping rotated solids use fitted volumes without self impulses', async (t) => {
    const scene = dumbbell(backend)
    Object.assign(scene.parts.root, { shape: 'sphere', rotation: [0, 0, 90] })
    Object.assign(scene.parts.end, {
      shape: 'cylinder',
      dimensions: [2, 2, 4],
      position: [1, 0, 0],
      rotation: [0, 90, 0],
    })
    Object.assign(scene.physics.bodies.root, { shape: 'sphere', mass: 4, compound: { end: 'cylinder' } })
    const w = await openPhysics(evaluate(scene))
    t.after(() => w.free())
    const mass = w.compoundMass('root')!
    closeTo(mass.parts.find((p) => p.name === 'end')!.massKg, 3)
    closeTo(mass.centerLocalMm[0], 0.75)
    closeTo(mass.inertiaKgMm2[0], 0.4 + 1.5)
    closeTo(mass.inertiaKgMm2[8], 0.4 + 19 / 4 + 0.75)
    for (let i = 0; i < 20; i++) w.step()
    assert.deepEqual(w.contacts(), [])
    closeTo(w.motion('root').centerMm[1], 0.75)
    closeTo(w.motion('root').centerMm[0], 0)
    w.impulse('root', [-1, 0, 0], { local: [1, 0, 0] })
    closeTo(w.motion('root').spinRadS[2], 1 / 5.9)
  })
}
test('simultaneous child contacts share one momentum balance and verify both arms', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene: evaluate(twin).scene,
    label: 'Twin impact',
  })
  const result = await studio.call('simulate', {
    revision,
    steps: 14,
    stride: 14,
    profile: true,
    certificate: { tick: 12, balances: 'inertia', materials: true, check: !!process.env.TEST_LEAN },
  })
  const c = result.certificate!
  assert.equal(c.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(c))
  assert.equal(c.bodyChecks, 3)
  assert.equal(c.armChecks, 2)
  assert.equal(c.inertiaChecks, 3)
  assert.equal(c.materialChecks, 2)
  assert.equal(c.energyChecks, 1)
  assert.equal(result.profile!.diagnostics!.impacts!.violations, 0)
  const data = await readFile(c.observations, 'utf8')
  const packet = JSON.parse(data)
  assert.equal(packet.version, 19)
  assert.deepEqual(Object.keys(packet.assemblies), ['bridge'])
  const [first, second] = packet.samples
  const right = first.ends[first.pair.indexOf('right')]
  const left = second.ends[second.pair.indexOf('left')]
  assert.equal(right.owner, 'bridge')
  assert.equal(left.owner, 'bridge')
  assert.deepEqual(right.after, left.after)
  closeTo(right.arm[0], 3)
  closeTo(left.arm[0], -3)
  closeTo(right.memberArm[0], 0)
  closeTo(right.after.angular[2], 3 * (Math.abs(first.impulse[1]) - Math.abs(second.impulse[1])))
  function damaged() {
    const packet = JSON.parse(data)
    const sample = packet.samples[0]
    const end = sample.ends[sample.pair.indexOf('right')]
    return { packet, end }
  }
  for (const corrupt of [
    ({ end }: ReturnType<typeof damaged>) => delete end.memberArm,
    ({ end }: ReturnType<typeof damaged>) => (end.owner = 'left'),
    ({ packet }: ReturnType<typeof damaged>) => (packet.version = 17),
    ({ packet }: ReturnType<typeof damaged>) => delete packet.assemblies,
  ]) {
    const bad = damaged()
    corrupt(bad)
    await assert.rejects(contactSource(JSON.stringify(bad.packet)))
  }
  if (process.env.TEST_LEAN) {
    for (const change of ['arm', 'inertia', 'symmetry']) {
      const expected = change === 'arm' ? 'arm' : 'inertia'
      const { packet, end } = damaged()
      if (change === 'arm') end.memberArm[0] += 1
      // Below the column tolerance, but violates exact tensor symmetry.
      else if (change === 'symmetry') packet.assemblies.bridge.inertiaKgMm2[1] += 1e-15
      else packet.assemblies.bridge.inertiaKgMm2[0] += 1
      const checked = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
      assert.equal(checked.status, 'rejected', JSON.stringify(checked))
      if (checked.status === 'rejected') assert.equal(checked.failedCheck, expected)
    }
  }
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' checks compound inertia, energy and off-center spring transfer', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const frame = evaluate({ ...counterweight, physics: { ...counterweight.physics, backend } })
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      scene: frame.scene,
      label: 'Counterweight',
    })
    const { certificate: cert } = await studio.call('simulate', {
      revision,
      steps: 4,
      stride: 4,
      certificate: { tick: 3, mechanical: true, check: !!process.env.TEST_LEAN },
    })
    assert.equal(cert!.status, process.env.TEST_LEAN ? 'verified' : 'unchecked', JSON.stringify(cert))
    const data = await readFile(cert!.observations, 'utf8')
    const packet = JSON.parse(data)
    assert.equal(packet.version, 18)
    const b = packet.mechanical.solids[0]
    assert.equal(b.assembly.parts.length, 3)
    assert.ok(Math.abs(b.spinRadS[1]) > 0)
    assert.equal(packet.mechanical.suspension.transfers.length, 1)
    packet.version = 9
    await assert.rejects(contactSource(JSON.stringify(packet)))
    packet.version = 18
    const incomplete = structuredClone(packet)
    delete incomplete.mechanical.suspension.transfers
    await assert.rejects(contactSource(JSON.stringify(incomplete)))
    if (process.env.TEST_LEAN && backend === 'native') {
      for (const change of [
        () => (b.assembly.inertiaKgMm2[0] += 1),
        () =>
          (b.assembly.parts.find((p: { name: string }) => p.name === 'wheel').orientation = [
            0, 0, 0, 1,
          ]),
        () => (b.assembly.centerLocalMm[0] += 0.1),
        () => (b.assembly.parts[0].massKg *= 1.01),
        () => (b.assembly.parts[0].dimensionsMm[0] += 1),
        () => (packet.mechanical.suspension.transfers[0].after.spinRadS[1] += 0.1),
      ]) {
        const saved = structuredClone(packet.mechanical)
        change()
        const result = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
        assert.equal(result.status, 'rejected', JSON.stringify(result))
        Object.assign(b, saved.solids[0])
        packet.mechanical.suspension = saved.suspension
      }
    }
  })
}

test('rotated assembly reconstructs its lever arm in world axes and replays deterministically', async (t) => {
  const scene = dumbbell('native')
  Object.assign(scene.parts.root, { rotation: [0, 0, 90] })
  Object.assign(scene.parts, { ball: { ...source.parts.left, position: [2.1, 6, 0] } })
  Object.assign(scene.physics.bodies, {
    ball: { type: 'dynamic', shape: 'sphere', velocity: [-12, 0, 0] },
  })
  const frame = evaluate(scene)
  async function run() {
    const packet = contactCertificate({ tick: 1, balances: 'inertia' }, 1)
    const w = await openPhysics(frame, packet.probes)
    t.after(() => w.free())
    w.step()
    return packet.serialize(1, frame.scene)
  }
  const data = await run()
  assert.equal(await run(), data)
  const {
    samples: [sample],
  } = JSON.parse(data)
  const end = sample.ends[sample.pair.indexOf('end')]
  closeTo(end.arm[1], 3)
  closeTo(end.memberArm[1], 0)
  const proof = await contactSource(data)
  if (process.env.TEST_LEAN) assert.equal((await checkContactSource(proof.source)).status, 'verified')
})

for (const backend of ['native', 'rapier'])
  for (const x of [-4, 4])
    test(
      backend + ' at x=' + x + ' impact log filters by a compound owner and identifies its struck child',
      async (t) => {
        const studio = openStudio()
        t.after(() => studio.close())
        const { revision } = await studio.call('replace', {
          base: (await studio.call('inspect', {})).revision,
          label: 'Gate',
          scene: sceneSchema.parse(gate(backend, x)),
        })
        const result = await studio.call('simulate', {
          revision,
          steps: 12,
          impactLog: { pair: ['arch', 'ball'] },
        })
        const event = result.impactLog!.events[0]
        assert.deepEqual(event.pair, ['ball', 'arch'])
        assert.deepEqual(event.colliders, ['ball', x < 0 ? 'west' : 'east'])
        assert.ok(
          event.pointMm.every((v, i) => Math.abs(v - [x, -1, 2][i]) < 0.01),
          JSON.stringify(event),
        )
      },
    )

function weightedPair(backend: string, densityScale = 3) {
  const scene = dumbbell(backend)
  Object.assign(scene.physics.bodies.root.compound, { end: { shape: 'box', densityScale } })
  return evaluate(scene)
}

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' distributes a fixed total mass by relative density and applies the resulting inertia',
    async (t) => {
      const w = await openPhysics(weightedPair(backend), { energy: true })
      t.after(() => w.free())
      const mass = w.compoundMass('root')!
      assert.deepEqual(
        mass.parts.map((p) => [p.name, p.massKg, p.densityScale ?? 1]),
        [
          ['end', 1.5, 3],
          ['root', 0.5, 1],
        ],
      )
      assert.deepEqual(mass.centerLocalMm, [4.5, 0, 0])
      // The cubes add 4/3 intrinsic inertia and 0.5*4.5² + 1.5*1.5² about Z.
      closeTo(mass.inertiaKgMm2[8], 89 / 6)
      closeTo(w.dynamicCenter('root').x, 4.5)
      w.impulse('root', [0, 2, 0], { local: [1.5, 0, 0] })
      closeTo(w.motion('root').velocityMmS[1], 1)
      closeTo(w.motion('root').spinRadS[2], 18 / 89)
    },
  )
  test(
    backend + ' reconstructs weighted compound energy and spring impulses independently',
    async (t) => {
      const scene = structuredClone(counterweight)
      scene.physics.backend = backend
      Object.assign(scene.physics.bodies.beam.compound, { ball: { shape: 'sphere', densityScale: 3 } })
      const studio = openStudio()
      t.after(() => studio.close())
      const { revision } = await studio.call('replace', {
        base: (await studio.call('inspect', {})).revision,
        label: 'Heavy ball',
        scene: evaluate(scene).scene,
      })
      const report = await studio.call('mass_properties', { revision, bodies: ['beam'] })
      const uniform = await studio.call('mass_properties', {
        revision,
        bodies: ['beam'],
        changes: { physics: evaluate(counterweight).scene.physics! },
      })
      assert.notDeepEqual(uniform.bodies.beam.centerLocalMm, report.bodies.beam.centerLocalMm)
      assert.deepEqual(await studio.call('mass_properties', { bodies: ['beam'] }), report)
      const { certificate } = await studio.call('simulate', {
        revision,
        steps: 4,
        stride: 4,
        certificate: { tick: 3, mechanical: true, check: !!process.env.TEST_LEAN },
      })
      assert.equal(certificate!.status, process.env.TEST_LEAN ? 'verified' : 'unchecked')
      const packet = JSON.parse(await readFile(certificate!.observations, 'utf8'))
      const parts = packet.mechanical.solids[0].assembly.parts
      assert.deepEqual(report.bodies.beam.parts, parts)
      assert.equal(parts[0].densityScale, 3)
      if (process.env.TEST_LEAN && backend === 'native') {
        parts[0].densityScale = 1
        const check = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
        assert.equal(check.status, 'rejected')
      }
    },
  )
}

test('mass inspection and support use the same center for weighted prefab instances', async (t) => {
  const pair = weightedPair('native').scene
  const scene = evaluate({
    ...pair,
    parts: undefined,
    physics: { ...pair.physics, bodies: {} },
    prefabs: { pair: { parts: pair.parts, bodies: pair.physics!.bodies } },
    instances: { sample: { prefab: 'pair', position: [3, 2, 1], rotation: [0, 0, 90] } },
  }).scene
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    scene,
    label: 'Rotated pair',
  })
  const { bodies } = await studio.call('mass_properties', { revision, bodies: ['sample_root'] })
  const info = bodies.sample_root
  assert.equal(info.massKg, 2)
  closeTo(info.centerWorldMm[0], 3)
  closeTo(info.centerWorldMm[1], 6.5)
  closeTo(info.centerWorldMm[2], 1)
  const args = { revision, objects: ['sample_root'], planeZ: 0, loads: [{ object: 'sample_root' }] }
  const audit = await studio.call('audit_support', args)
  assert.equal(audit.passed, false)
  closeTo(audit.timeline[0].marginMm!, -3.5)
  const override = await studio.call('audit_support', {
    ...args,
    loads: [{ object: 'sample_root', centerMm: [0, 0, 0] }],
  })
  assert.equal(override.passed, true)
  await assert.rejects(
    studio.call('mass_properties', { revision, bodies: ['sample_end'] }),
    /Unknown physics body/,
  )
})

test('density must be positive, finite and applied to a dynamic child', () => {
  for (const scale of [0, -1, Infinity, NaN, Number.MAX_VALUE])
    assert.throws(() => weightedPair('native', scale))
  const fixed = gate()
  Object.assign(fixed.physics.bodies.arch.compound, { east: { shape: 'cylinder', densityScale: 2 } })
  assert.throws(() => evaluate(fixed))
})

for (const backend of ['native', 'rapier']) {
  for (const shape of ['sphere', 'box', 'cylinder']) {
    test(
      backend + ' follows a rotating ' + shape + ' child through the arc and excludes the chord',
      async (t) => {
        for (const chord of [false, true]) {
          const s = dumbbell(backend)
          const xy = chord ? 3 : 6 / Math.sqrt(2)
          const probe = { shape, material: 'blue', dimensions: [0.5, 0.5, 0.5] }
          const frame = evaluate({
            ...s,
            parts: {
              root: s.parts.root,
              end: { ...probe, parent: 'root', position: [6, 0, 0] },
              probe: { ...probe, position: [xy, xy, 0] },
            },
            physics: {
              ...s.physics,
              dt: 0.01,
              bodies: {
                root: { type: 'kinematic', shape: 'box', compound: { end: shape }, sensor: true },
                probe: { type: 'fixed', shape },
              },
            },
            animation: {
              duration: 1,
              tracks: [
                {
                  target: 'parts.root.rotation',
                  keys: [
                    { time: 0, value: [0, 0, 0] },
                    { time: 0.01, value: [0, 0, 90] },
                  ],
                },
              ],
            },
          })
          const rays: RayQuery[] = [
            {
              origin: [xy, xy, -2],
              direction: [0, 0, 1],
              maxDistance: 4,
              includeSensors: true,
              exclude: ['probe'],
            },
          ]
          const w = await openPhysics(frame, { rayTransit: { rays, index: 0 } })
          t.after(() => w.free())
          w.step()
          assert.deepEqual(w.sensorState(), {
            overlaps: [],
            events: chord
              ? []
              : ['begin', 'end'].map((phase) => ({ sensor: 'root', other: 'probe', phase, substep: 1 })),
          })
          const entry = w.rayTransit()
          if (chord) assert.equal(entry, null)
          else {
            assert.equal(entry?.hit.part, 'end')
            closeTo(entry!.hit.point[0], xy)
            closeTo(entry!.hit.point[1], xy)
            if (shape === 'sphere') closeTo(entry!.fraction, 0.5 - (4 * Math.asin(0.25 / 12)) / Math.PI)
          }
        }
      },
    )
  }
}

for (const backend of ['native', 'rapier']) {
  test(backend + ' world-axis scanner follows the dynamic root around its mass center', async (t) => {
    const s = dumbbell(backend)
    // Equal masses put the pivot 3 mm from the scanner. A vertical beam
    // should pass through a small elevated sphere after a 0.45 rad turn.
    const theta = 0.45
    const frame = evaluate({
      ...s,
      parts: {
        ...s.parts,
        marker: {
          shape: 'sphere',
          dimensions: [0.1, 0.1, 0.1],
          position: [3 - 3 * Math.cos(theta), -3 * Math.sin(theta), 4],
          material: 'blue',
        },
      },
      physics: {
        ...s.physics,
        bodies: {
          root: { ...s.physics.bodies.root, angularVelocity: [0, 0, 120] },
          marker: { type: 'fixed', shape: 'sphere', sensor: true },
        },
      },
    })
    const rays: RayQuery[] = [
      { from: 'root', direction: [0, 0, 1], maxDistance: 6, includeSensors: true },
    ]
    const w = await openPhysics(frame, { rayTransit: { rays, index: 0 } })
    t.after(() => w.free())
    assert.equal(w.castRays(rays)[0], null)
    w.step()
    assert.equal(w.castRays(rays)[0], null)
    const hit = w.rayTransit()?.hit
    assert.equal(hit?.body, 'marker')
    const entry = theta - 2 * Math.asin(0.05 / 6)
    closeTo(hit.point[0], 3 - 3 * Math.cos(entry))
    closeTo(hit.point[1], -3 * Math.sin(entry))
    closeTo(hit.distance, 4)
  })
}
