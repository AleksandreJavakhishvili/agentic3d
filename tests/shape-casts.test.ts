import './isolated.js'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { checkContactSource } from '../src/physics/certificate.js'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { evaluate, openPhysics, openStudio, type ShapeCast, type ShapeHit } from '../src/sdk.js'
import { sweepSeparation } from '../src/physics/cast-bounds.js'
import { localPose } from '../src/pose.js'
import example from '../examples/physics.json' with { type: 'json' }
import level from '../examples/prism-lock.json' with { type: 'json' }
import route from '../examples/replays/prism-lock.json' with { type: 'json' }

type XYZ = [number, number, number]
function sequence(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 2 ** 32
  }
}
function scene(shape: string, rotation: XYZ = [0, 0, 0], backend = 'native') {
  return evaluate({
    ...example,
    parts: {
      body: {
        shape,
        material: 'brass',
        dimensions: shape === 'sphere' ? [6, 6, 6] : [6, 6, 10],
        rotation,
        position: [0, 0, 0],
      },
    },
    physics: { backend, bodies: { body: { type: 'fixed', shape } } },
  })
}
function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-6, actual + ' vs ' + expected)
}
function checkBounds(hit: ShapeHit | null, expected: number) {
  const b = hit?.bounds
  assert.ok(b?.status === 'bounded', JSON.stringify({ hit, expected }))
  assert.ok(b.lowerMm <= expected && expected <= b.upperMm, JSON.stringify({ b, expected }))
  assert.ok(b.upperMm - b.lowerMm <= 1e-8)
  near(new Vector3(...b.separatingAxis).length(), 1)
  return b
}
const forward: ShapeCast = { from: 'pearl', direction: [1, 0, 0], maxDistance: 200, exclude: ['deck'] }
const path: ShapeCast = {
  origin: [-10, 0, 0],
  direction: [2, 0, 0],
  maxDistance: 20,
  shape: { type: 'sphere', radius: 2 },
}
for (const backend of ['native', 'rapier']) {
  test(backend + ' sweeps oriented probes and reports target witnesses', async (t) => {
    const w = await openPhysics(scene('box', undefined, backend))
    t.after(() => w.free())
    const probes: ShapeCast[] = [
      { ...path, maxDistance: 5 },
      { ...path, shape: { type: 'box', halfExtents: [1, 2, 3], rotation: [0, 90, 0] } },
      { ...path, shape: { type: 'cylinder', radius: 1, halfHeight: 2, rotation: [0, 90, 0] } },
      {
        ...path,
        shape: { type: 'capsule', radius: 1, halfSegment: 2, rotation: [0, 90, 0] },
        margin: 0.25,
      },
      {
        ...path,
        shape: {
          type: 'hull',
          points: [
            [0, -1, 0],
            [0, 2, 0],
          ],
          rotation: [0, 0, -90],
        },
      },
      { ...path, origin: [-10, 4, 0] },
    ]
    const expected = [5, 4, 5, 3.75, 5, 7 - Math.sqrt(3)]
    const verified = w.castShapes(probes.map((q) => ({ ...q, verify: true })))
    const hits = w.castShapes(probes)
    hits.forEach((hit, i) => {
      assert.ok(hit?.point && hit.normal)
      assert.equal(hit.bounds, undefined)
      checkBounds(verified[i], expected[i])
      near(hit.distance, expected[i])
      near(hit.center[0], hit.distance - 10)
      near(hit.point[0], -3)
      near(hit.normal[0], i === 5 ? -Math.sqrt(3) / 2 : -1)
    })
    assert.deepEqual(w.castShapes([{ ...path, maxDistance: 4.99 }]), [null])
    for (const x of [0, -5]) {
      const [hit] = w.castShapes([{ ...path, origin: [x, 0, 0], direction: [-1, 0, 0] }])
      assert.ok(hit?.initialContact)
      assert.equal(hit.distance, 0)
      assert.equal(hit.normal, null)
      assert.equal(hit.point, null)
    }
    const [overlap, miss] = w.castShapes([
      { ...path, origin: [0, 0, 0], verify: true },
      { ...path, maxDistance: 1, verify: true },
    ])
    assert.deepEqual(overlap?.bounds, { status: 'unresolved', reason: 'initial contact', iterations: 0 })
    assert.equal(miss, null)
    assert.throws(() => w.castShapes([{ ...path, shape: undefined }]), /Specify/)
    assert.throws(() => w.castShapes([{ ...path, margin: -1 }]))
    assert.throws(() => w.castShapes(Array(33).fill(path)))
  })
  test(backend + ' sweeps the current collider with live filters', async (t) => {
    const w = await openPhysics(evaluate({ ...level, physics: { ...level.physics, backend } }))
    t.after(() => w.free())
    near(w.castShapes([forward])[0]!.distance, 29)
    w.setCollisions('pearl', ['foam', 'default'])
    assert.equal(w.castShapes([forward])[0]?.body, 'foam_field')
    w.enable('foam_field', false)
    near(w.castShapes([forward])[0]!.distance, 144)
    w.impulse('pearl', [40, 0, 0])
    w.step()
    assert.ok(w.castShapes([forward])[0]!.distance < 144)
    w.reset('pearl')
    near(w.castShapes([forward])[0]!.distance, 144)
    w.enable('pearl', false)
    assert.deepEqual(w.castReport([{ ...forward, verify: true }]).castMisses, [
      { status: 'disabled', pairs: 0 },
    ])
    assert.deepEqual(w.castShapes([forward]), [null])
    w.free()
    assert.throws(() => w.castShapes([forward]), /freed/)
  })
}
test('exact tangency and near misses on a sphere', async (t) => {
  const w = await openPhysics(scene('sphere'))
  t.after(() => w.free())
  const [hit, miss] = w.castShapes([
    { ...path, origin: [-10, 5, 0] },
    { ...path, origin: [-10, 5.00001, 0] },
  ])
  assert.equal(hit?.distance, 10)
  assert.deepEqual(hit.point, [0, 3, 0])
  assert.equal(miss, null)
})
test('separation requires positive clearance over the inclusive path', async (t) => {
  const w = await openPhysics(scene('sphere'))
  t.after(() => w.free())
  const report = w.castReport([
    { ...path, verify: true, maxDistance: 4.99 },
    { ...path, verify: true, origin: [-10, 5.00001, 0] },
    { ...path, verify: true, direction: [-1, 0, 0] },
    { ...path, verify: true, exclude: ['body'] },
    { ...path, maxDistance: 4 },
    { ...path, verify: true, maxDistance: 5 },
  ])
  assert.deepEqual(report.castHits.slice(0, 5), [null, null, null, null, null])
  assert.equal(report.castHits[5]?.distance, 5)
  const checks = report.castMisses!
  for (const [i, expected] of [0.01, 0.00001, 5].entries()) {
    const check = checks[i]
    assert.ok(check?.status === 'separated')
    assert.equal(check.pairs, 1)
    near(check.gapMm, expected)
  }
  assert.deepEqual(checks.slice(3), [{ status: 'empty', pairs: 0 }, null, null])
  assert.ok(!('castMisses' in w.castReport([{ ...path, maxDistance: 1 }])))
  const uncertain = w.castReport([
    { ...path, origin: [-10, 5.000001, 0], maxDistance: 1e9, verify: true },
  ])
  assert.equal(uncertain.castMisses?.[0]?.status, 'unresolved')
  // Feed deliberately wrong miss decisions to the checker in isolation.
  const ball = { bound: 2, radius: 2, support: () => new Vector3() }
  for (const [y, range] of [
    [0, 6],
    [0, 20],
    [4, 20],
  ]) {
    assert.equal(
      sweepSeparation(ball, new Vector3(-10, y, 0), new Vector3(1, 0, 0), ball, new Vector3(), range),
      null,
    )
  }
})
test('a rotated asymmetric hull respects its margin along an oblique segment', async (t) => {
  const w = await openPhysics(scene('box', [20, 32, 70]))
  t.after(() => w.free())
  const points: XYZ[] = [
    [0, 0, 0],
    [1, -2, 0],
    [0, 3, 0],
    [-1, 2, 4],
  ]
  const rotation: XYZ = [12, 25, -15]
  const origin: XYZ = [-15, 11, -4]
  const direction: XYZ = [1, 0.1, 0.2]
  const maxDistance = 25,
    margin = 1.2
  const { castMisses } = w.castReport([
    { shape: { type: 'hull', rotation, points }, origin, direction, maxDistance, margin, verify: true },
  ])
  const check = castMisses?.[0]
  assert.ok(check?.status === 'separated')
  const n = new Vector3(...check.separatingAxis)
  const p = localPose({ position: origin, rotation })
  const start = Math.min(...points.map((v) => new Vector3(...v).applyMatrix4(p).dot(n))) - margin
  const end = start + new Vector3(...direction).normalize().dot(n) * maxDistance
  const extent = axes([20, 32, 70]).reduce((sum, v, i) => sum + Math.abs(n.dot(v)) * [3, 3, 5][i], 0)
  assert.ok(check.gapMm <= Math.min(start, end) - extent)
})
test('casts in simulation and traces see the filter at each sample', async (t) => {
  const studio = openStudio()
  t.after(() => studio.close())
  const { revision } = await studio.call('replace', {
    scene: evaluate(level).scene,
    base: 1,
    label: 'sweep',
  })
  const sim = await studio.call('simulate', {
    revision,
    steps: 3,
    stride: 2,
    casts: [
      { ...forward, verify: true },
      { ...forward, verify: true, maxDistance: 20 },
    ],
  })
  assert.deepEqual(
    sim.frames.map((f) => f.castHits?.[0]?.distance),
    [29, 29, 29],
  )
  assert.equal(sim.frames[0].castMisses?.[1]?.status, 'separated')
  checkBounds(sim.frames[0].castHits![0], 29)
  assert.equal(sim.frames[0].castHits![0]?.order?.status, 'first')
  const trace = await studio.call('trace_game', {
    revision,
    ...route,
    casts: [
      { ...forward, verify: true },
      { ...forward, verify: true, maxDistance: 20 },
    ],
    stop: { kind: 'event', type: 'collisions' },
  })
  assert.equal(trace.samples[0].castMisses?.[1]?.status, 'separated')
  checkBounds(trace.samples[0].castHits![0], 29)
  assert.equal(trace.samples[0].castHits![0]?.order?.status, 'first')
  assert.equal(trace.samples.at(-2)?.castHits?.[0]?.body, 'coral_field')
  assert.equal(trace.samples.at(-1)?.castHits?.[0]?.body, 'foam_field')
})
test('near-parallel and grazing regression cases', async (t) => {
  const rotation: XYZ = [184.43201864138246, 350.8135173562914, 314.9619511887431]
  const box = await openPhysics(scene('box', rotation))
  t.after(() => box.free())
  const cases: ShapeCast[] = [
    {
      origin: [-15, -7.9968932047486305, -0.8845466487109661],
      direction: [1, 0, 0],
      maxDistance: 30,
      shape: {
        type: 'box',
        rotation: [127.65970135107636, 329.375870609656, 16.011007837951183],
        halfExtents: [1.7308302430808544, 1.7308302430808544, 2.8750002097710965],
      },
    },
    {
      origin: [-15, 0.3921952471137047, 6.5707895047962666],
      direction: [1, 0, 0],
      maxDistance: 30,
      shape: {
        type: 'cylinder',
        rotation: [81.46823862567544, 124.88287263549864, 268.5580736026168],
        radius: 0.9071948213875294,
        halfHeight: 3.374412046037614,
      },
    },
    {
      origin: [-15, -0.615956362336874, -6.986931219696999],
      direction: [1, 0, 0],
      maxDistance: 30,
      shape: {
        type: 'capsule',
        rotation: [235.88188734836876, 263.52301374077797, 169.4313386734575],
        radius: 1.2710776773653925,
        halfSegment: 3.5961051511019466,
      },
    },
  ]
  // A separating direction perpendicular to the path proves a miss for
  // the entire sweep, including both sub-micron clearances.
  const target = axes(rotation)
  cases.forEach(({ origin, shape }, i) => {
    const angle = [4.635042969253309, 0.08073893119725768, 3.222331584787051][i]
    const n = new Vector3(0, Math.sin(angle), Math.cos(angle))
    function span(basis: Vector3[], half: XYZ) {
      return basis.reduce((sum, v, j) => sum + Math.abs(n.dot(v)) * half[j], 0)
    }
    assert.ok(shape && (shape.type === 'box' || shape.type === 'cylinder' || shape.type === 'capsule'))
    const basis = axes(shape.rotation!)
    const axial = Math.abs(n.dot(basis[2]))
    const r =
      shape.type === 'box'
        ? span(basis, shape.halfExtents)
        : shape.type === 'cylinder'
          ? shape.halfHeight * axial + shape.radius * Math.sqrt(1 - axial ** 2)
          : shape.halfSegment * axial + shape.radius
    const gap = n.dot(new Vector3(...origin!)) - span(target, [3, 3, 5]) - r
    assert.ok(gap > 0.0003)
  })
  assert.deepEqual(box.castShapes(cases), [null, null, null])
  const cylinder = await openPhysics(
    scene('cylinder', [201.11052612774074, 23.48724788054824, 276.2628397811204]),
  )
  t.after(() => cylinder.free())
  near(
    cylinder.castShapes([
      {
        origin: [-15, 2.757050447165966, -0.8273435048758984],
        direction: [1, 0, 0],
        maxDistance: 30,
        shape: {
          type: 'cylinder',
          rotation: [321.73178689554334, 87.56677449680865, 10.303770639002323],
          radius: 1.7387042513489723,
          halfHeight: 3.842225187681615,
        },
      },
    ])[0]!.distance,
    8.33087727,
  )
})
test('a discarded support point recovers without stalling', async (t) => {
  const w = await openPhysics(scene('box', [51.50813290849328, 139.9139800015837, 282.5466063246131]))
  t.after(() => w.free())
  near(
    w.castShapes([
      {
        origin: [-15, 7.601204801350832, -0.8009439408779144],
        direction: [1, 0, 0],
        maxDistance: 30,
        shape: {
          type: 'cylinder',
          rotation: [56.73194878734648, 232.03972812741995, 293.44576391391456],
          radius: 0.5804872193746269,
          halfHeight: 1.431930992975831,
        },
      },
    ])[0]!.distance,
    15.59744183,
  )
})
test('rotated boxes distinguish a one-step clearance from tangency', async (t) => {
  const w = await openPhysics(scene('box', [0, 0, 30]))
  t.after(() => w.free())
  const step = 2 ** -50
  function cast(x: number, z: number, maxDistance: number) {
    return w.castReport([
      {
        origin: [x, 0, z],
        direction: [1, 0, 0],
        maxDistance,
        verify: true,
        shape: { type: 'box', rotation: [0, 0, -15], halfExtents: [2, 2, 2] },
      },
    ])
  }
  for (const [x, range] of [
    [0, 0],
    [0, 20],
    [-10, 20],
  ]) {
    const miss = cast(x, 7 + step, range)
    assert.equal(miss.castHits[0], null)
    const check = miss.castMisses?.[0]
    assert.ok(check?.status === 'separated' && check.gapMm > 0 && check.gapMm <= step)
    near(check.separatingAxis[2], 1)
    const touch = cast(x, 7, range).castHits[0]
    assert.ok(touch)
    if (x === 0) assert.equal(touch.distance, 0)
    else {
      near(touch.distance, 10 - (2 + 3 * Math.SQRT2) / Math.cos(Math.PI / 12))
      near(touch.point![2], 5)
    }
    near(cast(x, 7 - step, range).castHits[0]!.distance, touch.distance)
  }
})

// Reference projection using matrix columns for face normals. Each axis bounds the interval
// during which the two projected boxes overlap.
function axes(rotation: XYZ) {
  const matrix = localPose({ position: [0, 0, 0], rotation })
  return [0, 1, 2].map((i) => new Vector3().setFromMatrixColumn(matrix, i))
}
function interval(a: Vector3[], b: Vector3[], origin: Vector3, direction: Vector3) {
  let lo = 0,
    hi = 30
  const edges = a.flatMap((x) => b.map((y) => x.clone().cross(y)))
  for (const n of [...a, ...b, ...edges]) {
    const r = [...a, ...b].reduce((sum, v, i) => sum + Math.abs(n.dot(v)) * [3, 3, 5, 1, 2, 3][i], 0)
    const p = origin.dot(n),
      v = direction.dot(n)
    if (!v) {
      if (Math.abs(p) > r) return null
      continue
    }
    const x = (-r - p) / v,
      y = (r - p) / v
    lo = Math.max(lo, Math.min(x, y))
    hi = Math.min(hi, Math.max(x, y))
    if (lo > hi) return null
  }
  return lo
}
test('oriented box sweeps match continuous separating axes', async (t) => {
  const rotation: XYZ = [81, 23, 46]
  const w = await openPhysics(scene('box', rotation))
  t.after(() => w.free())
  const random = sequence(12345)
  const a = axes(rotation)
  for (let i = 0; i < 1000; i++) {
    const p = new Vector3(-15, 16 * random() - 8, 16 * random() - 8)
    const d = new Vector3(1, random() - 0.5, random() - 0.5).normalize()
    const rot: XYZ = [360 * random(), 360 * random(), 360 * random()]
    const expected = interval(a, axes(rot), p, d)
    const {
      castHits: [hit],
      castMisses,
    } = w.castReport([
      {
        verify: true,
        origin: p.toArray(),
        direction: d.toArray(),
        maxDistance: 30,
        shape: { type: 'box', rotation: rot, halfExtents: [1, 2, 3] },
      },
    ])
    if (expected === null) {
      assert.equal(hit, null)
      const check = castMisses?.[0]
      assert.ok(check?.status === 'separated')
      const n = new Vector3(...check.separatingAxis)
      const span = [...a, ...axes(rot)].reduce(
        (sum, v, i) => sum + Math.abs(v.dot(n)) * [3, 3, 5, 1, 2, 3][i],
        0,
      )
      const gap = p.dot(n) + Math.min(0, 30 * d.dot(n)) - span
      assert.ok(gap >= check.gapMm && check.gapMm > 0)
    } else {
      const point = new Vector3(...hit!.point!)
      const relative = point.clone().sub(p).addScaledVector(d, -hit!.distance)
      for (const [frame, offset, widths] of [
        [a, point, [3, 3, 5]],
        [axes(rot), relative, [1, 2, 3]],
      ] as const) {
        near(Math.max(...frame.map((n, i) => Math.abs(n.dot(offset)) - widths[i])), 0)
      }
      assert.ok(new Vector3(...hit!.normal!).dot(d) < 0)
      near(hit!.distance, expected)
      checkBounds(hit, expected)
    }
  }
})

// Find first contact independently by minimizing point-to-solid distance
// along the path, then bisecting the approach up to that minimum.
test('9,000 sphere casts match distances to rotated primitive solids', async (t) => {
  const random = sequence(572347)
  for (const type of ['cylinder', 'box', 'sphere']) {
    const rotation: XYZ = [random() * 360, random() * 360, random() * 360]
    const inverse = localPose({ position: [0, 0, 0], rotation }).invert()
    const w = await openPhysics(scene(type, rotation))
    t.after(() => w.free())
    for (let i = 0; i < 3000; i++) {
      const origin: XYZ = [-10, random() * 16 - 8, random() * 16 - 8]
      const radius = 0.01 + random() * 2
      function gap(t: number) {
        const { x, y, z } = new Vector3(...origin).addScaledVector(axis, t).applyMatrix4(inverse)
        if (type === 'sphere') return Math.hypot(x, y, z) - 3 - radius
        const radial =
          type === 'cylinder'
            ? Math.max(0, Math.hypot(x, y) - 3)
            : Math.hypot(Math.max(0, Math.abs(x) - 3), Math.max(0, Math.abs(y) - 3))
        return Math.hypot(radial, Math.max(0, Math.abs(z) - 5)) - radius
      }
      const axis = new Vector3(1, 0, 0)
      let a = 0,
        b = 20
      for (let j = 0; j < 65; j++) {
        const l = (2 * a + b) / 3,
          r = (a + 2 * b) / 3
        if (gap(l) < gap(r)) b = r
        else a = l
      }
      const {
        castHits: [hit],
        castMisses,
      } = w.castReport([{ ...path, verify: true, origin, shape: { type: 'sphere', radius } }])
      if (gap(b) > 0) {
        const check = castMisses?.[0]
        assert.ok(check?.status === 'separated')
        assert.ok(check.gapMm > 0 && check.gapMm <= gap(b) + 1e-10)
        assert.equal(hit, null)
        continue
      }
      a = 0
      for (let j = 0; j < 55; j++) {
        const c = (a + b) / 2
        if (gap(c) > 0) a = c
        else b = c
      }
      near(hit!.distance, b)
      const bounds = checkBounds(hit, b)
      const witness = new Vector3(...bounds.witnessPoint)
      const center = new Vector3(...origin).addScaledVector(axis, bounds.upperMm)
      assert.ok(witness.distanceTo(center) <= radius + 1e-9)
      const local = witness.applyMatrix4(inverse)
      if (type === 'sphere') assert.ok(local.length() <= 3 + 1e-9)
      else {
        assert.ok(Math.abs(local.z) <= 5 + 1e-9)
        const extent =
          type === 'cylinder'
            ? Math.hypot(local.x, local.y)
            : Math.max(Math.abs(local.x), Math.abs(local.y))
        assert.ok(extent <= 3 + 1e-9)
      }
      const normal = new Vector3(...bounds.separatingAxis)
      const along = normal.dot(axis)
      assert.ok(along < 0)
      const n = normal.clone().transformDirection(inverse)
      const support =
        type === 'sphere'
          ? 3
          : 5 * Math.abs(n.z) +
            3 * (type === 'cylinder' ? Math.hypot(n.x, n.y) : Math.abs(n.x) + Math.abs(n.y))
      const separation = new Vector3(...origin).dot(normal) + along * bounds.lowerMm - support - radius
      assert.ok(separation >= -1e-10 && separation < 1e-9)
    }
  }
})

test('a grazing edge cannot hide a slightly earlier flat face', async (t) => {
  const part = (position: number[]) => ({
    shape: 'box',
    material: 'brass',
    position,
    dimensions: [6, 6, 6],
  })
  const body = { type: 'fixed', shape: 'box' }
  const y = 4.9999999
  const edge = 7 - Math.sqrt(4 - (y - 3) ** 2)
  const face = edge - 1e-7
  const w = await openPhysics(
    evaluate({
      ...example,
      parts: { edge: part([0, 0, 0]), face: part([face - 5, y, 0]) },
      physics: { backend: 'native', bodies: { edge: body, face: body } },
    }),
  )
  t.after(() => w.free())
  for (const shape of [path.shape, { type: 'capsule' as const, radius: 2, halfSegment: 1 }]) {
    const q: ShapeCast = { ...path, shape, origin: [-10, y, 0], verify: true }
    const {
      castHits: [winner, alone],
    } = w.castReport([q, { ...q, exclude: ['face'] }])
    assert.equal(winner?.body, 'face')
    assert.ok(Math.abs(winner.distance - face) < 1e-12)
    assert.ok(winner.order?.status === 'first')
    assert.equal(winner.order.others, 1)
    assert.equal(winner.order.limiting?.body, 'edge')
    assert.ok(winner.order.limiting!.gapMm > 0)
    assert.ok(Math.abs(alone!.distance - edge) < 1e-9)
    assert.deepEqual(alone!.order, { status: 'first', others: 0 })
    assert.equal(w.castShapes([{ ...q, verify: false }])[0]?.body, 'face')
  }
})

test('verified ordering distinguishes ties, range boundaries and spawn overlaps', async (t) => {
  const part = { shape: 'box', material: 'brass', position: [0, 0, 0], dimensions: [6, 6, 6] }
  const body = { type: 'fixed', shape: 'box' }
  const w = await openPhysics(
    evaluate({
      ...example,
      parts: { a: part, b: part },
      physics: { backend: 'native', bodies: { a: body, b: body } },
    }),
  )
  t.after(() => w.free())
  const q = { ...path, verify: true }
  const {
    castHits: [tie, endpoint, initial],
  } = w.castReport([q, { ...q, maxDistance: 5 }, { ...q, origin: [0, 0, 0] }])
  assert.equal(tie?.body, 'a')
  assert.ok(tie.order?.status === 'ambiguous')
  assert.equal(tie.order.competitor.body, 'b')
  assert.deepEqual(endpoint?.order, { status: 'unresolved', reason: 'range boundary' })
  assert.ok(initial?.order?.status === 'ambiguous')
  assert.equal(initial.order.competitor.body, 'b')
  assert.equal(initial.order.competitor.overlap?.status, 'overlap')
  const [alone, touchBoth] = w.castReport([
    { ...q, origin: [0, 0, 0], exclude: ['b'] },
    { ...q, origin: [-5, 0, 0], maxDistance: 0 },
  ]).castHits
  assert.deepEqual(alone?.order, { status: 'first', others: 0 })
  assert.ok(touchBoth?.order?.status === 'ambiguous')
  assert.equal(touchBoth.order.competitor.overlap?.status, 'touching')
})

test('reversing a sphere and box sweep preserves the edge distance and target witness', async (t) => {
  const w = await openPhysics(scene('sphere'))
  t.after(() => w.free())
  const [h] = w.castShapes([
    { ...path, shape: { type: 'box', halfExtents: [1, 2, 1] }, origin: [-10, 4, 0], margin: 0.5 },
  ])
  assert.ok(h?.point && h.normal)
  near(h.distance, 9 - Math.sqrt(3.5 ** 2 - 4))
  near(new Vector3(...h.point).length(), 3)
  near(h.normal[1], 2 / 3.5)
})

test('mixed obstacles match analytic first entries from both sides', async (t) => {
  const random = sequence(937)
  const targets = Array.from({ length: 12 }, (_, i) => ({
    name: 'solid' + i,
    shape: ['box', 'sphere', 'cylinder'][i % 3],
    x: random() * 20 - 10,
    y: random() * 16 - 8,
    z: random() * 10 - 5,
  }))
  const parts = Object.fromEntries(
    targets.map(({ name, shape, x, y, z }) => [
      name,
      { shape, position: [x, y, z], material: 'brass', dimensions: [4, 4, 4] },
    ]),
  )
  const bodies = Object.fromEntries(targets.map(({ name, shape }) => [name, { type: 'fixed', shape }]))
  const world = await openPhysics(
    evaluate({ ...example, parts, physics: { backend: 'native', bodies } }),
  )
  t.after(() => world.free())
  const seen = new Set()
  for (let i = 0; i < 500; i++) {
    const sign = i % 2 ? 1 : -1,
      y = random() * 24 - 12,
      z = random() * 16 - 8
    const radius = 0.5 + random()
    const results = targets
      .flatMap((target) => {
        const dy = Math.abs(y - target.y),
          dz = Math.abs(z - target.z)
        // Slice the target expanded by the probe radius at this fixed Y and Z.
        const reach =
          target.shape === 'sphere'
            ? Math.sqrt((2 + radius) ** 2 - dy ** 2 - dz ** 2)
            : target.shape === 'box'
              ? 2 + Math.sqrt(radius ** 2 - Math.max(0, dy - 2) ** 2 - Math.max(0, dz - 2) ** 2)
              : Math.sqrt((2 + Math.sqrt(radius ** 2 - Math.max(0, dz - 2) ** 2)) ** 2 - dy ** 2)
        return Number.isFinite(reach) ? [{ target, distance: 20 + sign * target.x - reach }] : []
      })
      .sort((a, b) => a.distance - b.distance)
    const {
      castHits: [hit],
      castMisses,
    } = world.castReport([
      {
        shape: { type: 'sphere', radius },
        origin: [-20 * sign, y, z],
        direction: [sign, 0, 0],
        maxDistance: 40,
        verify: true,
      },
    ])
    if (!results.length) {
      assert.equal(hit, null)
      assert.equal(castMisses?.[0]?.status, 'separated')
      continue
    }
    const first = results[0]
    seen.add(first.target.shape)
    assert.equal(hit?.body, first.target.name)
    checkBounds(hit, first.distance)
    assert.ok(hit?.order?.status === 'first')
    assert.equal(hit.order.others, 11)
    near(hit.distance, first.distance)
  }
  assert.equal(seen.size, 3)
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' timed casts recover world witnesses for crossing and parallel motion', async (t) => {
    const w = await openPhysics(evaluate({ ...example, physics: { ...example.physics, backend } }))
    t.after(() => w.free())
    const q: ShapeCast = {
      ...path,
      origin: [-14, -26, 50],
      direction: [0, 1, 0],
      maxDistance: 52,
      durationSeconds: 0.2,
      verify: true,
    }
    const parallel: ShapeCast = {
      ...q,
      direction: [1, 0, 0],
      origin: [-51, 0, 50],
      exclude: ['tray', 'stop'],
    }
    const {
      castHits: [snapshot, crossing, along, overlap, overtaken, receding],
      castMisses,
    } = w.castReport([
      { ...q, durationSeconds: undefined },
      q,
      parallel,
      { ...parallel, origin: [-45, 0, 50] },
      { ...parallel, origin: [-25, 0, 50], maxDistance: 26 },
      { ...parallel, maxDistance: 26 },
    ])
    const watch: ShapeCast = {
      shape: q.shape,
      origin: [-6, 0, 50],
      durationSeconds: 0.2,
      maxDistance: 0,
      verify: true,
    }
    const {
      castHits: [held, inside],
      castMisses: misses,
    } = w.castReport([watch, { ...watch, origin: [0, 0, 0] }, { ...watch, origin: [0, 0, 70] }])
    assert.equal(held?.body, 'marble')
    assert.equal(held.order?.status, 'first')
    near(held.timeSeconds!, 0.1)
    near(held.point![0], -8)
    assert.equal(inside?.body, 'tray')
    assert.equal(inside.timeSeconds, 0)
    assert.equal(misses![2]?.status, 'separated')
    assert.equal(snapshot, null)
    assert.equal(crossing?.order?.status, 'first')
    const d = 26 - 8 / Math.SQRT2
    const bounds = checkBounds(crossing, d)
    near(crossing!.timeSeconds!, d / 260)
    near(crossing!.center[1], d - 26)
    for (const p of [crossing!.point!, bounds.witnessPoint]) {
      near(p[0], -14 - 2 / Math.SQRT2)
      near(p[1], -6 / Math.SQRT2)
    }
    assert.equal(along, null)
    const clearance = castMisses![2]
    assert.ok(clearance?.status === 'separated')
    near(clearance.gapMm, 3)
    assert.equal(overlap?.timeSeconds, 0)
    assert.equal(overlap?.initialContact, true)
    near(overtaken!.timeSeconds!, 7 / 130)
    checkBounds(overtaken, 7)
    assert.equal(receding, null)
    assert.equal(castMisses![5]?.status, 'separated')
    for (const durationSeconds of [0, -1, 61, Infinity])
      assert.throws(() => w.castShapes([{ ...q, durationSeconds }]))
  })

  test(
    backend + ' ranks moving obstacles by time and checks each competitor over the same interval',
    async (t) => {
      const part = (x: number) => ({ ...example.parts.marble, position: [x, 0, 0] })
      const body = (v: number) => ({ ...example.physics.bodies.marble, velocity: [v, 0, 0] })
      const w = await openPhysics(
        evaluate({
          ...example,
          parts: { a: part(18), b: part(48), c: part(78) },
          physics: { backend, bodies: { a: body(10), b: body(-80), c: body(-155) } },
        }),
      )
      t.after(() => w.free())
      const q: ShapeCast = { ...path, origin: [0, 0, 0], durationSeconds: 1, verify: true }
      const {
        castHits: [first, tie],
        castMisses,
      } = w.castReport([{ ...q, exclude: ['c'] }, q, { ...q, exclude: ['b', 'c'], maxDistance: 19 }])
      const watch: ShapeCast = { shape: path.shape, maxDistance: 0, durationSeconds: 1, verify: true }
      const {
        castHits: [arrival, onlyB, none],
        castMisses: clear,
      } = w.castReport([watch, { ...watch, exclude: ['c'] }, { ...watch, durationSeconds: 0.4 }])
      assert.equal(arrival?.body, 'c')
      assert.equal(arrival.order?.status, 'first')
      assert.equal(arrival.distance, 0)
      near(arrival.timeSeconds!, 70 / 155)
      assert.deepEqual(arrival.center, [0, 0, 0])
      near(arrival.point![0], 2)
      const interval = arrival.bounds
      assert.ok(interval?.status === 'bounded')
      assert.equal(interval.lowerMm, 0)
      assert.equal(interval.upperMm, 0)
      assert.ok(interval.lowerSeconds! <= 70 / 155 && interval.upperSeconds! >= 70 / 155)
      near(interval.witnessPoint[0], 2)
      const simultaneous = w.castReport([{ ...watch, origin: [8, 0, 0] }]).castHits[0]
      assert.equal(simultaneous?.body, 'b')
      near(simultaneous.timeSeconds!, 0.4)
      assert.equal(simultaneous.order?.status, 'ambiguous')
      if (simultaneous.order?.status === 'ambiguous') {
        const competitor = simultaneous.order.competitor
        assert.equal(competitor.body, 'c')
        assert.ok(competitor.bounds.lowerSeconds! <= 0.4 && competitor.bounds.upperSeconds! >= 0.4)
      }
      near(onlyB!.timeSeconds!, 0.5)
      assert.equal(none, null)
      assert.equal(clear![2]?.status, 'separated')
      assert.equal(w.castShapes([{ ...watch, durationSeconds: undefined }])[0], null)
      assert.throws(() => w.castShapes([{ ...watch, maxDistance: 1 }]), /direction/)
      assert.throws(() => w.castRays([{ direction: [1, 0, 0], maxDistance: 0 }]))
      assert.equal(first?.body, 'b')
      near(first.timeSeconds!, 0.4)
      checkBounds(first, 8)
      assert.equal(first.order?.status, 'first')
      if (first.order?.status === 'first') near(first.order.limiting!.gapMm, 6)
      assert.equal(tie?.order?.status, 'ambiguous')
      if (tie?.order?.status === 'ambiguous') {
        const b = tie.order.competitor.bounds
        assert.ok(b.status === 'bounded' && b.lowerMm <= 8 && b.upperMm >= 8)
      }
      assert.equal(castMisses![2]?.status, 'separated')
    },
  )
}

test('timed sweeps against multiple moving spheres match quadratic roots in seconds', async (t) => {
  const random = sequence(349)
  const vector = (span: number): XYZ => [0, 0, 0].map(() => span * (random() - 0.5)) as XYZ
  const targets = Array.from({ length: 8 }, (_, i) => ({
    name: 's' + i,
    position: vector(60),
    velocity: vector(80),
  }))
  const w = await openPhysics(
    evaluate({
      ...example,
      parts: Object.fromEntries(
        targets.map((b) => [b.name, { ...example.parts.marble, position: b.position }]),
      ),
      physics: {
        backend: 'native',
        bodies: Object.fromEntries(
          targets.map((b) => [b.name, { ...example.physics.bodies.marble, velocity: b.velocity }]),
        ),
      },
    }),
  )
  t.after(() => w.free())
  let hits = 0
  for (let i = 0; i < 2000; i++) {
    const origin = vector(80),
      direction = vector(1),
      durationSeconds = 0.1 + random()
    const maxDistance = i >= 1000 ? 0 : 60
    const velocity = new Vector3(...direction).setLength(maxDistance / durationSeconds)
    let earliest = Infinity,
      name
    for (const b of targets) {
      const p = new Vector3(...origin).sub(new Vector3(...b.position))
      const v = velocity.clone().sub(new Vector3(...b.velocity))
      const a = v.lengthSq(),
        half = p.dot(v),
        c = p.lengthSq() - 64
      const time = c <= 0 ? 0 : (-half - Math.sqrt(half * half - a * c)) / a
      if (time >= 0 && time <= durationSeconds && time < earliest) {
        earliest = time
        name = b.name
      }
    }
    const {
      castHits: [hit],
      castMisses,
    } = w.castReport([{ ...path, origin, direction, durationSeconds, maxDistance, verify: true }])
    assert.equal(hit?.body, name)
    if (hit) {
      hits++
      near(hit.timeSeconds!, earliest)
      if (earliest > 0) {
        const interval = checkBounds(hit, (maxDistance * earliest) / durationSeconds)
        assert.ok(interval.lowerSeconds! <= earliest && earliest <= interval.upperSeconds!)
        assert.equal(hit.order?.status, 'first')
      }
    } else assert.equal(castMisses![0]?.status, 'separated')
  }
  assert.ok(hits > 50 && hits < 1950)
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' overlap stops follow actual gravity between sparse samples', async (t) => {
    const studio = openStudio()
    t.after(() => studio.close())
    const { revision } = await studio.call('replace', {
      base: (await studio.call('inspect', {})).revision,
      label: 'Volume',
      scene: evaluate({ ...example, physics: { ...example.physics, backend } }).scene,
    })
    const volume: ShapeCast = {
      origin: [-14, 0, 6],
      shape: { type: 'sphere', radius: 3 },
      maxDistance: 0,
      verify: true,
    }
    const request = { revision, steps: 30, casts: [{ ...volume, durationSeconds: 0.2 }, volume] }
    const dense = await studio.call('simulate', { ...request, stride: 1 })
    assert.equal(dense.frames[0].castMisses?.[0]?.status, 'separated')
    const enter = dense.frames.findIndex((f) => f.castHits?.[1]?.body === 'marble')
    const exit = dense.frames.findIndex((f) => f.step > enter && !f.castHits?.[1])
    assert.ok(enter > 0 && exit > enter && exit < 30)
    for (const phase of ['enter', 'exit', 'change', 'hit', 'miss'] as const) {
      const result = await studio.call('simulate', {
        ...request,
        stride: 30,
        stop: { kind: 'cast', index: 1, phase },
      })
      const tick = phase === 'exit' ? exit : phase === 'miss' ? 1 : enter
      assert.deepEqual(result.frames, [dense.frames[0], dense.frames[tick]])
      const event = result.breakpoint
      assert.ok(event?.kind === 'cast')
      assert.equal(event.tick, tick)
      assert.equal(event.previous?.body, dense.frames[tick - 1].castHits?.[1]?.body)
      assert.equal(event.current?.body, dense.frames[tick].castHits?.[1]?.body)
    }
    const empty = await studio.call('simulate', {
      ...request,
      steps: enter - 1,
      stride: 30,
      stop: { kind: 'cast', index: 1, phase: 'enter' },
    })
    assert.equal(empty.breakpoint, null)
    await assert.rejects(
      studio.call('simulate', { ...request, stop: { kind: 'cast', index: 2, phase: 'hit' } }),
      /Missing casts entry/,
    )
  })
}

test('overlap witnesses lie in both oriented boxes for a static volume', async (t) => {
  const rotation: XYZ = [33, 59, -12],
    a = axes(rotation)
  const w = await openPhysics(scene('box', rotation))
  t.after(() => w.free())
  const random = sequence(879)
  let overlaps = 0
  for (let i = 0; i < 1000; i++) {
    const p = new Vector3(...[0, 1, 2].map(() => 14 * random() - 7))
    const rot: XYZ = [360 * random(), 360 * random(), 360 * random()],
      b = axes(rot)
    const {
      castHits: [hit],
      castMisses,
    } = w.castReport([
      {
        origin: p.toArray(),
        maxDistance: 0,
        verify: true,
        shape: { type: 'box', rotation: rot, halfExtents: [1, 2, 3] },
      },
    ])
    if (interval(a, b, p, new Vector3()) === null) {
      assert.equal(hit, null)
      assert.equal(castMisses![0]?.status, 'separated')
    } else {
      overlaps++
      assert.equal(hit?.initialContact, true)
      const proof = hit.overlap
      assert.ok(proof?.status === 'overlap', JSON.stringify({ p, rot, proof }))
      const point = new Vector3(...proof.witnessPoint)
      a.forEach((axis, j) => assert.ok(Math.abs(point.dot(axis)) <= [3, 3, 5][j] + 1e-9))
      point.sub(p)
      b.forEach((axis, j) => assert.ok(Math.abs(point.dot(axis)) <= [1, 2, 3][j] + 1e-9))
    }
  }
  assert.ok(overlaps > 200 && overlaps < 800)
})

test('coincident centers, strict overlap, tangency and tiny gaps remain distinct', async (t) => {
  const w = await openPhysics(scene('sphere'))
  t.after(() => w.free())
  const [same, shallow, touch, miss] = w.castShapes(
    [0, 5 - 1e-6, 5, 5 + 1e-6].map((x) => ({
      ...path,
      maxDistance: 0,
      origin: [x, 0, 0],
      verify: true,
    })),
  )
  for (const [hit, x] of [
    [same, 0],
    [shallow, 5 - 1e-6],
  ] as const) {
    const proof = hit?.overlap
    assert.ok(proof?.status === 'overlap')
    const p = new Vector3(...proof.witnessPoint)
    assert.ok(p.length() <= 3 + 1e-9)
    assert.ok(p.distanceTo(new Vector3(x, 0, 0)) <= 2 + 1e-9)
  }
  assert.equal(touch?.overlap?.status, 'touching')
  assert.equal(miss, null)
})

for (const backend of ['native', 'rapier']) {
  test(backend + ' zero-travel casts resolve both sides of exact face and edge contact', async (t) => {
    const w = await openPhysics(scene('box', undefined, backend))
    t.after(() => w.free())
    const probes: NonNullable<ShapeCast['shape']>[] = [
      { type: 'sphere', radius: 2 },
      { type: 'box', halfExtents: [2, 2, 2] },
    ]
    for (const shape of probes) {
      const query: ShapeCast = {
        shape,
        maxDistance: 0,
        verify: true,
      }
      const ulp = 2 ** -50
      const {
        castHits: [inside, touch, outside],
        castMisses,
      } = w.castReport([5 - ulp, 5, 5 + ulp].map((x) => ({ ...query, origin: [x, 0, 0] })))
      assert.equal(inside?.overlap?.status, 'overlap')
      const proof = touch?.overlap
      assert.ok(proof?.status === 'touching')
      assert.equal(proof.exact.numerator, '0')
      assert.deepEqual(proof.witnessPoint, [3, 0, 0])
      assert.equal(outside, null)
      const separation = castMisses![2]
      assert.ok(separation?.status === 'separated')
      assert.ok(separation.gapMm > 0 && separation.gapMm <= ulp)
      assert.equal(separation.exact?.unit, shape.type === 'sphere' ? 'mm²' : 'mm')
    }
    const edge: ShapeCast = {
      maxDistance: 0,
      verify: true,
      origin: [6, 7, 0],
      shape: { type: 'sphere', radius: 5 },
    }
    const [sphere, rounded] = w.castShapes([
      edge,
      { ...edge, origin: [7, 8, 0], shape: { type: 'box', halfExtents: [1, 1, 1] }, margin: 5 },
    ])
    for (const hit of [sphere, rounded]) {
      assert.ok(hit?.overlap?.status === 'touching')
      assert.deepEqual(hit.overlap.witnessPoint, [3, 3, 0])
    }
  })
}

test('static sphere gap smaller than floating-point distance resolution stays positive', async (t) => {
  const w = await openPhysics(scene('sphere'))
  t.after(() => w.free())
  const y = 2 ** -30
  assert.equal(Math.hypot(5, y), 5)
  const q: ShapeCast = { maxDistance: 0, origin: [5, y, 0], shape: { type: 'sphere', radius: 2 } }
  const { castHits, castMisses } = w.castReport([q, { ...q, verify: true }])
  assert.deepEqual(castHits, [null, null])
  const gap = castMisses![1]
  assert.ok(gap?.status === 'separated' && gap.exact)
  assert.equal(BigInt(gap.exact.numerator), 1n << BigInt(gap.exact.denominatorPower - 60))
  assert.ok(gap.gapMm > 0 && gap.gapMm <= (y * y) / 10)
})

test(
  'Lean recomputes static contact residuals from independently scaled coordinates',
  { skip: !process.env.TEST_LEAN },
  async (t) => {
    const w = await openPhysics(scene('box'))
    t.after(() => w.free())
    const source = await readFile('verification/lean/BoxGap.lean', 'utf8')
    const checks: string[] = []
    for (const offset of [-1, 0, 1]) {
      for (const round of [true, false]) {
        const [x, y] = round ? [6, 7] : [5, 0]
        const {
          castHits: [hit],
          castMisses,
        } = w.castReport([
          {
            shape: round ? { type: 'sphere', radius: 5 } : { type: 'box', halfExtents: [2, 2, 2] },
            maxDistance: 0,
            origin: [x + offset * 2 ** -50, y, 0],
            verify: true,
          },
        ])
        const evidence = hit?.overlap ?? castMisses?.[0]
        assert.ok(evidence && 'exact' in evidence && evidence.exact)
        assert.equal(evidence.status, offset < 0 ? 'overlap' : offset > 0 ? 'separated' : 'touching')
        const { numerator, denominatorPower } = evidence.exact
        const coordinate = '(' + x + ' + (' + offset + ' : Rat)/2^50)'
        const residual = round
          ? 'sq (dist ⟨' + coordinate + ',0,0,3⟩) + sq (dist ⟨7,0,0,3⟩) - sq 5'
          : 'gap ⟨' + coordinate + ',0,2,3⟩'
        checks.push(
          'example : ' +
            residual +
            ' = (' +
            numerator +
            ' : Rat)/2^' +
            denominatorPower +
            ' := by decide +kernel',
        )
      }
    }
    const result = await checkContactSource(source + '\nopen BoxGap\n' + checks.join('\n'))
    assert.equal(result.status, 'verified', JSON.stringify(result))
  },
)

test('initial contact ordering checks competitor clearance at time zero even for a long forecast', async (t) => {
  const part = (x: number) => ({ ...example.parts.marble, dimensions: [6, 6, 6], position: [x, 0, 0] })
  const moving = { ...example.physics.bodies.marble, velocity: [-100, 0, 0] }
  const ulp = 2 ** -50
  const w = await openPhysics(
    evaluate({
      ...example,
      parts: { a: part(5 + ulp), b: part(5) },
      physics: { backend: 'native', bodies: { a: moving, b: moving } },
    }),
  )
  t.after(() => w.free())
  const volume: ShapeCast = { shape: path.shape, origin: [0, 0, 0], verify: true, maxDistance: 0 }
  const [held, forecast] = w.castReport([volume, { ...volume, durationSeconds: 1 }]).castHits
  for (const hit of [held, forecast]) {
    assert.equal(hit?.body, 'b')
    assert.equal(hit.overlap?.status, 'touching')
    assert.ok(hit.order?.status === 'first')
    const other = hit.order.limiting
    assert.equal(other?.body, 'a')
    assert.ok(other.gapMm > 0 && other.gapMm <= ulp)
  }
  assert.equal(forecast?.timeSeconds, 0)
})

test('moving sphere distinguishes a sub-ulp starting gap from initial contact and grazing', async (t) => {
  const w = await openPhysics(scene('sphere'))
  t.after(() => w.free())
  const y = 2 ** -30
  const q: ShapeCast = { ...path, origin: [5, y, 0], maxDistance: 10, verify: true }
  const [away, inward, tangent, short, outward] = w.castShapes([
    q,
    { ...q, direction: [-1, 0, 0] },
    { ...q, direction: [0, -1, 0], maxDistance: y },
    { ...q, direction: [0, -1, 0], maxDistance: y - 2 ** -83 },
    { ...q, direction: [0, 1, 0] },
  ])
  assert.equal(away, null)
  assert.equal(outward, null)
  assert.equal(inward?.initialContact, false)
  // (5-t)^2 + y^2 = 25 gives t = y^2/(10-t).
  assert.equal(inward.distance, (y * y) / 10)
  assert.equal(tangent?.distance, y)
  assert.equal(tangent.initialContact, false)
  assert.equal(short, null)
})

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' aligned box casts distinguish tiny gaps, grazing faces and inclusive endpoints',
    async (t) => {
      const w = await openPhysics(scene('box', undefined, backend))
      t.after(() => w.free())
      const ulp = 2 ** -50
      const q: ShapeCast = {
        shape: { type: 'box', halfExtents: [2, 2, 2] },
        direction: [1, 0, 0],
        maxDistance: 10,
        verify: true,
      }
      const {
        castHits: [away, inward, outside, parallel, short, endpoint, initial],
        castMisses,
      } = w.castReport([
        { ...q, origin: [5 + ulp, 0, 0] },
        { ...q, origin: [5 + ulp, 0, 0], direction: [-1, 0, 0] },
        { ...q, origin: [-10, 5 + ulp, 0] },
        { ...q, origin: [-10, 5, 0] },
        { ...q, origin: [-10, 0, 0], maxDistance: 5 - ulp },
        { ...q, origin: [-10, 0, 0], maxDistance: 5 },
        { ...q, origin: [5, 0, 0] },
      ])
      assert.equal(away, null)
      assert.equal(inward?.distance, ulp)
      assert.equal(inward.initialContact, false)
      assert.deepEqual(inward.normal, [1, 0, 0])
      assert.deepEqual(inward.point, [3, 0, 0])
      assert.equal(outside, null)
      assert.equal(parallel?.distance, 5)
      assert.deepEqual(parallel.normal, [-1, 0, 0])
      assert.deepEqual(parallel.point, [-3, 3, 0])
      assert.equal(short, null)
      assert.equal(endpoint?.distance, 5)
      assert.equal(initial?.overlap?.status, 'touching')
      for (const i of [0, 2, 4]) {
        const clear = castMisses![i]
        assert.ok(clear?.status === 'separated')
        assert.ok(clear.gapMm > 0 && clear.gapMm <= ulp)
      }
    },
  )
}

test('diagonal box paths isolate single-instant corner contact and cross-axis separation', async (t) => {
  const w = await openPhysics(scene('box'))
  t.after(() => w.free())
  const ulp = 2 ** -51
  const {
    castHits: [inside, touch, miss],
    castMisses,
  } = w.castReport(
    [-ulp, 0, ulp].map((offset) => ({
      shape: { type: 'box', halfExtents: [2, 2, 2] },
      direction: [1, 1, 0],
      origin: [-7, 3 + offset, 0],
      maxDistance: 8,
      verify: true,
    })),
  )
  assert.equal(inside?.distance, touch?.distance)
  // The supplied normalized component is binary64(1 / sqrt(2)). Its
  // exact reciprocal times two lies just above binary64(2 * sqrt(2)).
  assert.equal(touch?.distance, 2 * Math.SQRT2 + 2 ** -51)
  assert.deepEqual(touch.point, [-3, 3, 0])
  assert.equal(miss, null)
  const gap = castMisses![2]
  assert.ok(gap?.status === 'separated')
  assert.ok(gap.gapMm > 0 && gap.gapMm <= ulp / Math.SQRT2)
  near(gap.separatingAxis[0], -Math.SQRT1_2)
  near(gap.separatingAxis[1], Math.SQRT1_2)
})

for (const backend of ['native', 'rapier']) {
  test(
    backend + ' box clearance uses circular edges and separates adjacent floating-point paths',
    async (t) => {
      const w = await openPhysics(scene('box', undefined, backend))
      t.after(() => w.free())
      const ulp = 2 ** -50
      const q: ShapeCast = {
        ...path,
        shape: { type: 'box', halfExtents: [1, 1, 1] },
        margin: 1,
        verify: true,
      }
      const {
        castHits: [away, enter, parallel, edge, nearEdge, oblique, short, endpoint],
        castMisses,
      } = w.castReport([
        { ...q, origin: [5 + ulp, 0, 0] },
        { ...q, origin: [5 + ulp, 0, 0], direction: [-1, 0, 0] },
        { ...q, origin: [-10, 5 + ulp, 0] },
        { ...q, origin: [-10, 5, 0] },
        { ...q, origin: [-10, 5 - ulp, 0] },
        { ...q, origin: [-10, 4.8, 0] },
        { ...q, maxDistance: 5 - ulp },
        { ...q, maxDistance: 5 },
      ])
      assert.equal(away, null)
      assert.equal(enter?.distance, ulp)
      assert.equal(enter.initialContact, false)
      assert.equal(parallel, null)
      assert.equal(edge?.distance, 6)
      assert.deepEqual(edge.point, [-3, 3, 0])
      assert.deepEqual(edge.normal, [0, 1, 0])
      assert.ok(nearEdge && nearEdge.distance < 6 && nearEdge.distance > 5.99999995)
      near(oblique!.distance, 5.4)
      near(oblique!.normal![0], -0.6)
      near(oblique!.normal![1], 0.8)
      assert.deepEqual(oblique!.point, [-3, 3, 0])
      assert.equal(short, null)
      assert.equal(endpoint?.distance, 5)
      for (const i of [0, 2, 6]) {
        const check = castMisses![i]
        assert.ok(check?.status === 'separated')
        assert.ok(check.gapMm > 0 && check.gapMm <= ulp)
      }
    },
  )
}
test('rounded corner tangent with all three offsets active and a single point of contact', async (t) => {
  const w = await openPhysics(scene('box'))
  t.after(() => w.free())
  // Core offsets at closest approach are [2,-2,1], perpendicular to [1,1,0].
  const {
    castHits: [inside, touch, miss],
    castMisses,
  } = w.castReport(
    [-1, 0, 1].map((i) => ({
      shape: { type: 'box', halfExtents: [1, 1, 1] },
      origin: [5, -7, 7 + i * 2 ** -50],
      direction: [1, 1, 0],
      maxDistance: 4,
      margin: 3,
      verify: true,
    })),
  )
  assert.ok(inside && inside.distance < Math.SQRT2)
  assert.equal(touch?.distance, Math.SQRT2 + 2 ** -52)
  assert.deepEqual(touch.point, [3, -3, 5])
  assert.equal(miss, null)
  const clear = castMisses![2]
  assert.ok(clear?.status === 'separated')
  assert.ok(clear.gapMm > 0 && clear.gapMm <= 2 ** -50 / 3)
  near(clear.separatingAxis[0], 2 / 3)
  near(clear.separatingAxis[1], -2 / 3)
  near(clear.separatingAxis[2], 1 / 3)
})

test('a clearance radius below the coordinate spacing keeps an exterior normal', async (t) => {
  const w = await openPhysics(scene('box'))
  t.after(() => w.free())
  for (const margin of [1e-20, Number.MIN_VALUE]) {
    const [hit] = w.castShapes([{ ...path, shape: { type: 'box', halfExtents: [1, 1, 1] }, margin }])
    assert.equal(hit?.distance, 6)
    assert.deepEqual(hit.normal, [-1, 0, 0])
    assert.deepEqual(hit.point, [-3, 0, 0])
  }
})

test('batch pruning keeps terminal corner hits and accounts for the entire probe and margin', async (t) => {
  const w = await openPhysics(scene('box'))
  t.after(() => w.free())
  const corner = { origin: [3, 3, 15] as XYZ, direction: [0, 0, -1] as XYZ, maxDistance: 10 }
  const rays = w.castRays([corner, { ...corner, origin: [0, 0, 0] }])
  near(rays[0]!.distance, 10)
  near(rays[1]!.distance, 5)
  const wide: ShapeCast = {
    ...corner,
    origin: [5, 5, 17],
    shape: { type: 'box', halfExtents: [2, 2, 2] },
  }
  const rounded: ShapeCast = {
    ...corner,
    origin: [10, 0, 0],
    maxDistance: 0,
    shape: { type: 'sphere', radius: 1 },
    margin: 6,
  }
  const { castHits, castMisses } = w.castReport([
    wide,
    rounded,
    { ...rounded, origin: [10.01, 0, 0], verify: true },
  ])
  near(castHits[0]!.distance, 10)
  assert.equal(castHits[1]?.initialContact, true)
  assert.equal(castHits[2], null)
  assert.equal(castMisses?.[2]?.status, 'separated')
})
