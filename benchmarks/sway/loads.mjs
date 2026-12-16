const sides = ['left', 'right']
const upper = [
  { object: 'body', kg: 2 },
  { object: 'head', kg: 1 },
  ...sides.flatMap((s) => [
    { object: s + 'Arm', kg: 0.2 },
    { object: s + 'Hand', kg: 0.1 },
  ]),
]
const legs = sides.flatMap((s) =>
  Object.entries({ Thigh: 0.08, Knee: 0.02, Shin: 0.06, Boot: 0.1, Sole: 0.04 }).map(([part, kg]) => ({
    object: s + part,
    kg,
  })),
)

export const upperBody = upper
export const fullBody = upper.concat(legs)
export function supportCheck(loads, hz) {
  return {
    objects: sides.map((s) => s + 'Sole'),
    planeZ: 0,
    minContacts: 1,
    minMargin: 2,
    hz,
    loads,
    inertial: { gravityMmS2: [0, 0, -9810], staticFriction: 0.6 },
  }
}

// Uniform solid ellipsoids and elliptical cylinders, with local Z as
// the cylinder axis. Use the same physical dimensions as the rig.
export function rotatingLoads(parts) {
  return fullBody.map(({ object, kg }) => {
    const { shape, dimensions } = parts[object]
    if (shape !== 'sphere' && shape !== 'cylinder') throw Error('Unknown mass shape ' + shape)
    const [xx, yy, zz] = dimensions.map(
      (d, i) => (kg * d * d) / (shape === 'sphere' ? 20 : i === 2 ? 12 : 16),
    )
    return { object, kg, inertiaKgMm2: [yy + zz, 0, 0, 0, xx + zz, 0, 0, 0, xx + yy] }
  })
}

export const rates = [48, 60, 96, 120, 144, 180, 200, 239, 240, 241, 270, 299]

export function bindLegs(scene, tall) {
  const rise = tall ? 30 : 0
  if (tall) {
    scene.parts.body.position[2] += rise
    for (const side of sides) {
      const thigh = scene.parts[side + 'Thigh'],
        shin = scene.parts[side + 'Shin']
      thigh.dimensions[2] = 70
      shin.dimensions[2] = 80
      shin.position[2] = 80
      scene.parts[side + 'Knee'].position[2] = 120
      thigh.position[2] = 155
    }
  }
  return rise
}
