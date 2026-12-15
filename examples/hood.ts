import { lattice, latticePanel } from '../src/physics/lattice.js'
const plastic = { yieldStrain: 0.04, flowPerSecond: 22 }
export const hood = latticePanel(
  13,
  15,
  (x, v, rim) => {
    const u = 2 * x - 1
    const camber = 0.09 * (1 - u * u) * 4 * v * (1 - v)
    return {
      position: [0.57 * u, 0.78 + 1.31 * v, 0.192 - 0.105 * v * v + camber],
      massKg: rim ? 0 : 0.055,
    }
  },
  {
    axial: { ...plastic, stiffness: 85000 },
    second: { ...plastic, stiffness: 6500 },
    diagonal: { ...plastic, stiffness: 30000, breakStrain: 0.16 },
  },
)
export function hoodPanel() {
  const surface = lattice({ ...hood, dampingPerSecond: 23, iterations: 10 })
  const rim = hood.nodes.flatMap(({ massKg, position }, id) =>
    massKg ? [] : [{ id, position: [...position] }],
  )
  let target: Float64Array | undefined,
    remaining = 0
  return {
    step(dt: number, shape?: Float64Array) {
      if (shape) {
        target = shape
        remaining = Math.ceil(0.09 / dt)
      }
      if (target && remaining) {
        for (const { id, position: p } of rim) {
          for (let k = 0; k < 3; k++) p[k] += (target[3 * id + k] - p[k]) / remaining
          surface.pin(id, [p[0], p[1], p[2]])
        }
        remaining--
        if (!remaining) target = undefined
      }
      return surface.step(dt)
    },
    snapshot: surface.snapshot,
  }
}
