import { evaluate, openPhysics } from '../../src/sdk.ts'
import example from '../../examples/physics.json' with { type: 'json' }
import { localPose } from '../../src/pose.ts'
import { Vector3, Quaternion } from 'three'
import R from '@dimforge/rapier3d-compat'
// Every path is parallel to X. Check the reported axis at both endpoints.
// For disagreements also search the transverse plane without using that axis.
function separation(type, rotation, { shape: s, origin, maxDistance }, axis) {
  const inv = (rotation) => localPose({ rotation, position: [0, 0, 0] }).invert()
  const a = inv(rotation),
    b = inv(s.rotation),
    p = new Vector3(...origin)
  let gap = -Infinity
  for (let i = 0; i < (axis ? 1 : 100000); i++) {
    const n = axis ?? new Vector3(0, Math.sin((i * Math.PI) / 50000), Math.cos((i * Math.PI) / 50000))
    const u = n.clone().applyMatrix4(a),
      v = n.clone().applyMatrix4(b)
    const r = s.halfExtents
      ? v.toArray().reduce((sum, x, j) => sum + Math.abs(x) * s.halfExtents[j], 0)
      : s.halfHeight
        ? s.radius * Math.hypot(v.x, v.y) + s.halfHeight * Math.abs(v.z)
        : s.radius + s.halfSegment * Math.abs(v.z)
    gap = Math.max(
      gap,
      p.dot(n) +
        Math.min(0, n.x * maxDistance) -
        r -
        3 * (type === 'box' ? Math.abs(u.x) + Math.abs(u.y) : Math.hypot(u.x, u.y)) -
        5 * Math.abs(u.z),
    )
  }
  return gap
}
await R.init()
let seed = 234567
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2 ** 32
}
const axes = () => [random() * 360, random() * 360, random() * 360]
const quat = (rotation, type) =>
  new Quaternion()
    .setFromRotationMatrix(localPose({ position: [0, 0, 0], rotation }))
    .multiply(type === 'box' ? new Quaternion() : new Quaternion(Math.SQRT1_2, 0, 0, Math.SQRT1_2))
const geom = (type, r, h) =>
  type === 'box'
    ? new R.Cuboid(r, r, h)
    : type === 'cylinder'
      ? new R.Cylinder(h, r)
      : new R.Capsule(h, r)
for (const type of ['box', 'cylinder']) {
  const rotation = axes()
  const frame = evaluate({
    ...example,
    parts: {
      body: { shape: type, material: 'brass', dimensions: [6, 6, 10], rotation, position: [0, 0, 0] },
    },
    physics: { backend: 'native', bodies: { body: { type: 'fixed', shape: type } } },
  })
  const world = await openPhysics(frame)
  const collider = geom(type, 3, 5)
  for (const t of ['box', 'cylinder', 'capsule']) {
    let largeOursCloser = 0,
      bounded = 0,
      unresolved = 0,
      maxWidth = 0,
      maxOurs = 0,
      maxRapier = 0,
      oursCloser = 0,
      rapierCloser = 0
    let separated = 0,
      unresolvedMisses = 0
    let disagreements = 0,
      confirmedMisses = 0,
      peak = 0,
      large = 0
    for (let i = 0; i < 30000; i++) {
      const p = new Vector3(-15, random() * 16 - 8, random() * 16 - 8)
      const radius = 0.01 + random() * 2,
        h = 0.01 + random() * 4
      const rot = axes()
      const shape = {
        type: t,
        rotation: rot,
        ...(t === 'box'
          ? { halfExtents: [radius, radius, h] }
          : t === 'cylinder'
            ? { radius, halfHeight: h }
            : { radius, halfSegment: h }),
      }
      const query = { origin: p.toArray(), direction: [1, 0, 0], maxDistance: 30, shape, verify: true }
      const expected = geom(t, radius, h).castShape(
        p,
        quat(rot, t),
        new Vector3(1, 0, 0),
        collider,
        new Vector3(),
        quat(rotation, type),
        new Vector3(),
        0,
        30,
        true,
      )

      const {
        castHits: [got],
        castMisses,
      } = world.castReport([query])
      if (!got) {
        const check = castMisses[0]
        if (check.status === 'separated') {
          const axis = new Vector3(...check.separatingAxis)
          const gap = separation(type, rotation, query, axis)
          if (!(Math.abs(axis.length() - 1) < 1e-12 && gap >= check.gapMm && check.gapMm > 0))
            throw Error(JSON.stringify({ check, query, gap }))
          separated++
        } else {
          if (!unresolvedMisses) console.error(JSON.stringify({ type, rotation, query, check }))
          unresolvedMisses++
        }
      }
      if (!!got !== !!expected) {
        disagreements++
        const gap = separation(type, rotation, query)
        if (!got && gap > 0) confirmedMisses++
        else {
          console.error({ type, rotation, query, gap, got, expected })
          process.exitCode = 1
        }
      } else if (got) {
        const diff = Math.abs(got.distance - expected.time_of_impact)
        peak = Math.max(peak, diff)
        if (diff > 0.005) large++
        const b = got.bounds
        if (b.status !== 'bounded') {
          unresolved++
          if (unresolved === 1) console.error(JSON.stringify({ b, query, type, rotation }))
          continue
        }
        bounded++
        const error = (x) => Math.max(Math.abs(x - b.lowerMm), Math.abs(x - b.upperMm))
        const minError = (x) => Math.max(0, b.lowerMm - x, x - b.upperMm)
        maxWidth = Math.max(maxWidth, b.upperMm - b.lowerMm)
        maxOurs = Math.max(maxOurs, error(got.distance))
        maxRapier = Math.max(maxRapier, error(expected.time_of_impact))
        if (error(got.distance) < minError(expected.time_of_impact)) {
          oursCloser++
          if (diff > 0.005) largeOursCloser++
        }
        if (error(expected.time_of_impact) < minError(got.distance)) rapierCloser++
      }
    }
    console.log(
      JSON.stringify({
        target: type,
        probe: t,
        trials: 30000,
        disagreements,
        confirmedMisses,
        separated,
        unresolvedMisses,
        maxDistanceDifferenceMm: peak,
        overFiveMicrons: large,
        bounded,
        unresolved,
        maxWidthMm: maxWidth,
        maxAgenticErrorMm: maxOurs,
        maxRapierErrorMm: maxRapier,
        agenticCloser: oursCloser,
        rapierCloser,
        inconclusive: bounded - oursCloser - rapierCloser,
        agenticCloserOverFiveMicrons: largeOursCloser,
      }),
    )
  }
  world.free()
}
