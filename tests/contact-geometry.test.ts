import './isolated.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, openPhysics } from '../src/sdk.js'
import { contactCertificate, contactSource, checkContactSource } from '../src/physics/certificate.js'
import type { ContactGeometry } from '../src/physics/geometry-certificate.js'
import source from '../examples/glancing.json' with { type: 'json' }
import twin from '../examples/twin-impact.json' with { type: 'json' }

async function capture(scene: unknown, tick = 1, balances?: 'inertia') {
  const frame = evaluate(scene)
  const collector = contactCertificate({ tick, geometry: true, balances }, tick)
  const w = await openPhysics(frame, collector.probes)
  try {
    for (let i = 0; i < tick; i++) w.step()
    return collector.serialize(1, frame.scene)
  } finally {
    w.free()
  }
}

function pairs() {
  const parts: Record<string, unknown> = {},
    bodies: Record<string, unknown> = {}
  const shapes = ['sphere', 'box', 'cylinder']
  let j = 0
  for (const a of shapes)
    for (const b of shapes) {
      const x = 10 * j++
      for (const [suffix, shape, z] of [
        ['A', a, 2.05],
        ['B', b, 0],
      ] as const) {
        const name = a + '_' + b + suffix
        parts[name] = {
          shape,
          position: [x, 0, z],
          dimensions: [2, 2, 2],
          material: 'blue',
          rotation: [0, 0, 25],
        }
        bodies[name] = {
          shape,
          friction: 0,
          restitution: 0,
          ...(suffix === 'A' ? { type: 'dynamic', velocity: [0, 0, -12] } : { type: 'fixed' }),
        }
      }
    }
  return { ...source, parts, physics: { ...source.physics, bodies } }
}
test('all nine ordered primitive pairs verify rotated contacts before positional correction', async () => {
  const data = await capture(pairs(), 1, 'inertia')
  const packet = JSON.parse(data)
  assert.equal(packet.version, 20)
  assert.equal(new Set(packet.samples.map((s: { pair: string[] }) => s.pair[0])).size, 9)
  for (const { geometry } of packet.samples) {
    assert.ok(Math.abs(geometry.overlapMm - 0.05) < 1e-8)
    assert.ok(Math.abs(geometry.poses[0].center[2] - 1.95) < 1e-8)
  }
  const certificate = await contactSource(data)
  assert.equal(certificate.geometryChecks, packet.samples.length)
  if (process.env.TEST_LEAN) {
    const result = await checkContactSource(certificate.source)
    assert.equal(result.status, 'verified', JSON.stringify(result))
  }
})

test('contact geometry binds the physical part to its assembly inertia and arm', async () => {
  const data = await capture(twin, 12, 'inertia')
  const verified = await contactSource(data)
  assert.equal(verified.geometryChecks, 2)
  assert.equal(verified.armChecks, 2)
  if (process.env.TEST_LEAN) assert.equal((await checkContactSource(verified.source)).status, 'verified')
  const packet = JSON.parse(data)
  const sample = packet.samples[0]
  sample.geometry.poses[sample.pair.indexOf('right')].dimensions[1] += 1
  await assert.rejects(contactSource(JSON.stringify(packet)), /disagrees with inertia/)
  delete sample.geometry
  await assert.rejects(contactSource(JSON.stringify(packet)), /geometry/)
})

test('geometry-only replay rejects altered contact, separation, normal and intersection witness', async () => {
  const data = await capture(twin, 12)
  const proof = await contactSource(data)
  assert.equal(proof.geometryChecks, 2)
  if (!process.env.TEST_LEAN) return
  assert.equal((await checkContactSource(proof.source)).status, 'verified')
  for (const change of [
    (g: ContactGeometry) => (g.pointMm[0] += 0.3),
    (g: ContactGeometry) => (g.poses[1].center[0] += 5),
    (g: ContactGeometry) => (g.overlapMm += 0.3),
    (g: ContactGeometry) => (g.witnessMm[2] += 5),
    (_: ContactGeometry, n: number[]) => n.splice(0, 3, 1, 0, 0),
  ]) {
    const packet = JSON.parse(data)
    const sample = packet.samples[0]
    change(sample.geometry, sample.normal)
    const result = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
    assert.equal(result.status, 'rejected', JSON.stringify(result))
    if (result.status === 'rejected') assert.equal(result.failedCheck, 'geometry')
  }
})

test('geometry cannot be silently ignored for mechanical snapshots', () => {
  assert.throws(
    () => contactCertificate({ tick: 1, mechanical: true, geometry: true }, 1),
    /Geometry requires/,
  )
})

test('sphere contacts verify the rim of a turned cylinder and an embedded center', async () => {
  const d = 0.95 / Math.sqrt(2)
  const fixture = {
    ...source,
    parts: {
      rim: { ...source.parts.left, shape: 'cylinder', rotation: [0, 90, 0], position: [0, 0, 0] },
      edge: { ...source.parts.left, position: [1 + d, 1 + d, 0] },
      ball: { ...source.parts.left, position: [10.2, 0, 0] },
      block: { ...source.parts.right, shape: 'box', position: [10, 0, 0] },
    },
    physics: {
      ...source.physics,
      bodies: {
        edge: { type: 'dynamic', shape: 'sphere' },
        rim: { type: 'fixed', shape: 'cylinder' },
        ball: { type: 'dynamic', shape: 'sphere' },
        block: { type: 'fixed', shape: 'box' },
      },
    },
  }
  const data = await capture(fixture, 1, 'inertia')
  const { samples } = JSON.parse(data)
  assert.equal(samples.length, 2)
  const depths = samples.map((s: { geometry: ContactGeometry }) => s.geometry.overlapMm).sort()
  assert.ok(Math.abs(depths[0] - 0.05) < 1e-8)
  assert.ok(Math.abs(depths[1] - 1.8) < 1e-8)
  const proof = await contactSource(data)
  if (process.env.TEST_LEAN) {
    const result = await checkContactSource(proof.source)
    assert.equal(result.status, 'verified', JSON.stringify(result))
  }
})

test('a uniformly scaled sweep cannot substitute for the observed sphere contact', async (t) => {
  const frame = evaluate(source)
  const collector = contactCertificate({ tick: 1, sweeps: true, geometry: true }, 1)
  const world = await openPhysics(frame, collector.probes)
  t.after(() => world.free())
  world.step()
  const data = collector.serialize(1, frame.scene)
  const packet = JSON.parse(data)
  const sweep = packet.samples[0].sweep
  assert.ok(sweep)
  const good = await contactSource(data)
  assert.equal(good.sweepChecks, 1)
  if (!process.env.TEST_LEAN) return
  assert.equal((await checkContactSource(good.source)).status, 'verified')
  for (const key of ['p', 'v', 'a']) sweep[key] = sweep[key].map((x: number) => 2 * x)
  sweep.radius *= 2
  const bad = await checkContactSource((await contactSource(JSON.stringify(packet))).source)
  assert.equal(bad.status, 'rejected', JSON.stringify(bad))
  if (bad.status === 'rejected') assert.equal(bad.failedCheck, 'geometry')
})

test('a shallow box tilt produces two contact points on the lower edge', async () => {
  const tilt = 0.08
  const scene = {
    ...source,
    parts: {
      a: { ...source.parts.left, shape: 'box', rotation: [0, tilt, 0], position: [0, 0, 2] },
      b: { ...source.parts.right, shape: 'box', position: [0, 0, 0] },
    },
    physics: {
      ...source.physics,
      bodies: {
        a: { type: 'dynamic', shape: 'box', velocity: [0, 0, -0.01] },
        b: { type: 'fixed', shape: 'box' },
      },
    },
  }
  const data = await capture(scene, 1, 'inertia')
  const { samples } = JSON.parse(data)
  assert.equal(samples.length, 2)
  // Small nonzero acceleration must not reinstate a size-only gap.
  const lightGravity = await capture({ ...scene, physics: { ...scene.physics, gravity: [0, 0, -1] } })
  assert.equal(JSON.parse(lightGravity).samples.length, 2)
  const theta = (tilt * Math.PI) / 180
  for (const s of samples) {
    assert.ok(Math.abs(s.geometry.pointMm[0] - (Math.cos(theta) - Math.sin(theta))) < 1e-9)
    assert.ok(s.ends[0].after.spin[1] < 0)
  }
  const proof = await contactSource(data)
  if (process.env.TEST_LEAN) {
    const result = await checkContactSource(proof.source)
    assert.equal(result.status, 'verified', JSON.stringify(result))
  }
})
