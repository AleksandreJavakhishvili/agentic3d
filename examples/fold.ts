import { catchScene } from './catch.js'
import { sceneSchema } from '../src/schema.js'

// One continuous grid returns over its fixed lower half.
export function foldScene(selfCollision = true) {
  const base = catchScene()
  const positions: number[] = [],
    indices: number[] = [],
    pins: number[] = []
  const columns = 7
  const path = [
    [-20, 0],
    [-15, 0],
    [-10, 0],
    [-5, 0],
    [0, 0],
    [5, 0],
    [10, 0],
    [15, 0],
    [20, 0],
    [20, 4],
    [20, 8],
    [15, 8],
    [10, 8],
    [5, 8],
    [0, 8],
    [-5, 8],
    [-10, 8],
  ]
  for (const [row, [x, z]] of path.entries())
    for (let j = 0; j < columns; j++) {
      const k = row * columns + j
      positions.push(x, j * 5 - 15, z)
      if (z === 0) pins.push(k)
      if (row && j) indices.push(k - columns - 1, k - 1, k, k - columns - 1, k, k - columns)
    }
  return sceneSchema.parse({
    ...base,
    name: 'Fold',
    assets: { ribbon: { positions, indices } },
    parts: {
      ribbon: {
        shape: 'mesh',
        asset: 'ribbon',
        position: [0, 0, 4],
        dimensions: [40, 30, 8],
        material: 'rim',
      },
      floor: { ...base.parts!.floor, position: [0, 0, -2] },
    },
    physics: {
      backend: 'native',
      bodies: {},
      substeps: 4,
      dt: 1 / 240,
      cloth: {
        ribbon: {
          pins,
          mass: 0.025,
          damping: 6,
          radius: 0.5,
          ...(selfCollision ? { selfCollision: true } : {}),
        },
      },
    },
    camera: { eye: [-64, -109, 46], target: [0, 0, 3], span: 64 },
  })
}
