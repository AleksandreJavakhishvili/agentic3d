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
