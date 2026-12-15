import './isolated.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import R from '@dimforge/rapier3d-compat'
import { range } from '../examples/crash-sim.js'
import {
  crushZone,
  crushBody,
  type ImpactMotion,
  type ImpactVelocity,
  type ImpactContact,
  type ImpactRegion,
  type RegionHit,
} from '../src/physics/crush.js'
import { rigidWasmFile } from '../src/portable/files.js'
test('successive dents stay local, saturate and agree on host and WASM', () => {
  function run(module?: WebAssembly.Module) {
    const zone = crushZone(
      new Float32Array([0, 0, 0, 3, 0, 0]),
      { yieldNewtons: 100, hardeningNPerM: 0, limitM: 1, radiusM: 1, fraction: 1 },
      module,
    )
    const dent = (j: number, x: number) => zone.impact(j, 2, [x, 0, 0], [0, -1, 0])
    assert.throws(() => dent(-1, 0))
    const first = dent(10, 0)
    assert.equal(first.depth, 0.25)
    const second = dent(30, 3)
    assert.equal(second.work, 75)
    assert.equal(second.depth, 1)
    assert.deepEqual([...second.positions], [0, -0.25, 0, 3, -0.75, 0])
    assert.equal(dent(5, 0).work, 0)
    return [first, second]
  }
  assert.deepEqual(run(), run(new WebAssembly.Module(readFileSync(rigidWasmFile))))
})
test('Range 72 distinguishes rigid stops from moving blocks and detects offset hits', async () => {
  await R.init()
  const wheels = [-1, 1].flatMap((a) =>
    [-1, 1].map((b) => ({ x: a * 0.768, y: b * 1.3, radius: 0.336, steer: b > 0 })),
  )
  function run(lane: number) {
    const sim = range(wheels, lane)
    try {
      let peak = sim.step(0, 0, false)
      for (let i = 0; i < 570; i++) {
        const hit = sim.step(1, 0, false)
        if (hit.impulse > peak.impulse) peak = hit
      }
      return peak
    } finally {
      sim.world.free()
    }
  }
  const wall = run(0),
    blocks = run(1),
    post = run(2)
  assert.ok(wall.impulse > 40000 && blocks.impulse > 1000 && blocks.impulse < wall.impulse)
  assert.ok(post.post && post.x > 0 && !wall.post)
  assert.deepEqual(run(1), blocks)
})

test('body impact includes angular response and caps simultaneous work on native and WASM', () => {
  const motion: ImpactMotion = {
    massKg: 2,
    principalMoments: [1, 2, 4],
    localCenter: [0, 0, 0],
    principalFrame: [0, 0, 0, 1],
    rotation: [0, 0, 0, 1],
    velocity: [0, 3, 0],
    angularVelocity: [0, 0, 0],
  }
  const nose: ImpactRegion = {
    yieldNewtons: 100,
    hardeningNPerM: 0,
    limitM: 1,
    radiusM: 1,
    fraction: 1,
    inward: [0, -1, 0],
  }
  function run(module?: WebAssembly.Module) {
    const create = () => crushBody(new Float32Array([0, 0, 0, 2, 0, 0]), { a: nose, b: nose }, module)
    const centered: RegionHit = { impulseNs: 2, contact: [0, 0, 0] }
    const corner: RegionHit = { impulseNs: 2, contact: [2, 0, 0] }
    const single = create().impact(motion, { a: centered })
    assert.equal(single.regions.a.effectiveKg, 2)
    assert.equal(single.work, 5)
    const offset = create().impact(motion, { b: corner })
    assert.equal(offset.regions.b.effectiveKg, 2 / 3)
    assert.equal(offset.work, 3)
    assert.deepEqual([...offset.positions], [0, 0, 0, 2, -0.03, 0])
    const both = create().impact(motion, { a: centered, b: centered })
    // One 4 Ns resultant reduces speed from 3 to 1 m/s. Total is 8 J, not 10.
    assert.equal(both.work, 8)
    assert.equal(both.regions.a.work, 4)
    const spin = create().impact({ ...motion, angularVelocity: [0, 0, -2] }, { b: corner })
    assert.equal(spin.regions.b.closingMps, -1)
    assert.equal(spin.work, 0)
    const s = Math.SQRT1_2
    const rotated = create().impact(
      { ...motion, rotation: [0, 0, s, s], velocity: [-3, 0, 0], principalFrame: [0, s, 0, s] },
      { b: corner },
    )
    assert.ok(Math.abs(rotated.regions.b.effectiveKg - 1 / 4.5) < 1e-12)
    assert.ok(Math.abs(rotated.regions.b.closingMps - 3) < 1e-12)
    const body = create()
    assert.throws(() => body.impact({ ...motion, rotation: [0, 0, 0, 0] }, { a: centered }))
    assert.equal(body.impact(motion, { a: centered }).work, single.work)
    return [single, offset, both, spin, rotated]
  }
  assert.deepEqual(run(), run(new WebAssembly.Module(readFileSync(rigidWasmFile))))
})
test('each barrier deforms the corresponding face and preserves mass and the opposite plane', async () => {
  await R.init()
  for (const [face, x, y] of [
    ['front', 0, 1],
    ['rear', 0, -1],
    ['left', -1, 0],
    ['right', 1, 0],
  ] as const) {
    const sim = range([], 0, new Float32Array([x * 0.92, y * 2.22, 0, -x * 0.92, -y * 2.22, 0]))
    try {
      sim.car.setTranslation({ x: x * 11.45, y: y > 0 ? 68.6 : y < 0 ? -9.6 : 0, z: 0.62 }, true)
      sim.car.setLinvel({ x: x * 15, y: y * 15, z: 0 }, true)
      const mass = sim.car.mass()
      let moved = false
      for (let i = 0; i < 24; i++) {
        const hit = sim.step(0, 0, false)
        if (!hit.damage?.work) continue
        const p = hit.damage.positions
        assert.equal(hit.strongest, face)
        assert.ok((p[0] - p[3]) * x + (p[1] - p[4]) * y < 2 * (x ? 0.92 : 2.22))
        assert.ok(Math.abs(p[3] + x * 0.92) + Math.abs(p[4] + y * 2.22) < 1e-5)
        moved = true
      }
      assert.ok(moved, face)
      assert.deepEqual(
        Object.keys(sim.depths).filter((k) => sim.depths[k as typeof face] > 0),
        [face],
      )
      assert.ok(Math.abs(mass - sim.car.mass()) < 0.01)
      const offset = sim.nose.translationWrtParent()!
      const size = sim.nose.halfExtents()
      assert.ok(size)
      assert.ok(Math.abs((x ? size.x : size.y) - offset.x * x - offset.y * y - (x ? 0.92 : 2.22)) < 1e-5)
    } finally {
      sim.world.free()
    }
  }
})

test('contact work follows pair kinetic loss, including moving and spinning targets', () => {
  const region: ImpactRegion = {
    inward: [0, -1, 0],
    fraction: 1,
    yieldNewtons: 100,
    hardeningNPerM: 0,
    limitM: 1,
    radiusM: 1,
  }
  const velocity = (y: number, spin = 0): ImpactVelocity => ({
    velocity: [0, y, 0],
    angularVelocity: [0, 0, spin],
  })
  const motion = (y: number): ImpactMotion => ({
    massKg: 2,
    principalMoments: [1, 1, 1],
    localCenter: [0, 0, 0],
    principalFrame: [0, 0, 0, 1],
    rotation: [0, 0, 0, 1],
    ...velocity(y),
  })
  function run(module?: WebAssembly.Module) {
    const create = () => crushBody(new Float32Array([0, 0, 0]), { nose: region, other: region }, module)
    const hit = (j: number, from: number, to: number, spin = 0): ImpactContact<'nose'> => ({
      region: 'nose',
      impulseNs: j,
      contact: [0, 0, 0],
      target: {
        localArm: [spin ? 1 : 0, 0, 0],
        rotation: [0, 0, 0, 1],
        before: velocity(from),
        after: velocity(to, spin),
      },
    })
    // 2 kg at 3 m/s captures 1 kg at rest. Kinetic energy falls from 9 to 6 J.
    const capture = (boost: number) =>
      create().impactContacts(motion(3 + boost), velocity(2 + boost), [hit(2, boost, boost + 2)])
    const result = capture(0)
    assert.equal(result.work, 3)
    assert.equal(result.regions.nose.closingMps, 3)
    assert.deepEqual(result, capture(37))
    assert.deepEqual(result, capture(-15))
    // Elastic solution conserves all 9 J.
    const elastic = create().impactContacts(motion(3), velocity(1), [hit(4, 0, 4)])
    assert.equal(elastic.work, 0)
    // Target gains 2 J of translation and 2 J of rotation, car loses 9 J.
    const spinning = create().impactContacts(motion(5), velocity(4), [hit(2, 0, 2, 2)])
    assert.equal(spinning.work, 5)
    const shell = create()
    assert.throws(() => shell.impactContacts(motion(3), velocity(2), [hit(-1, 0, 2)]))
    assert.throws(() => shell.impactContacts(motion(3), velocity(2), [hit(2, 0, 2)], -1))
    assert.equal(shell.impactContacts(motion(3), velocity(2), [hit(2, 0, 2)], 2).work, 0)
    // A split manifold gives the same work and point, even across buffer growth.
    const split = shell.impactContacts(
      motion(3),
      velocity(2),
      Array.from({ length: 32 }, (_, i) => ({
        ...hit(2 / 32, 0, 2),
        contact: [i % 2 ? 1 : -1, 0, 0] as [number, number, number],
      })),
    )
    assert.deepEqual(split, result)
    // Equal and opposite relative work cancels before charging any region.
    const simultaneous = shell.impactContacts(motion(3), velocity(2), [
      hit(2, 0, 2),
      { ...hit(2, 3, 5), region: 'other' },
    ])
    assert.equal(simultaneous.work, 0)
    assert.deepEqual(simultaneous.positions, result.positions)
    return [result, elastic, spinning, split, simultaneous]
  }
  assert.deepEqual(run(), run(new WebAssembly.Module(readFileSync(rigidWasmFile))))
})
