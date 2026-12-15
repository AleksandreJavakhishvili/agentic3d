import { mkdir } from 'node:fs/promises'
import { compose } from '../src/compose.js'

const { mat, add, box, tube, light, save } = compose('Meridian coupe')
const lacquer = mat('lacquer', '#cb351b', 0.24, 'metal')
const glass = mat('smoked', '#142431', 0.15, 'metal')
const graphite = mat('graphite', '#141820', 0.34, 'metal')
const tires = mat('rubber', '#17181c', 0.67)
const alloy = mat('alloy', '#d3d6df', 0.22, 'metal')
const pearl = mat('porcelain', '#fff7dc', 0.18)
const floor = mat('studio', '#a0a4ab', 0.58)
box(floor, [0, 0, -1], [400, 400, 2], 0)

// Local XY is the transverse section. Local Z runs from tail to nose.
function shell(
  material: string,
  stations: [number, number, number, number][],
  position: [number, number, number],
  dimensions: [number, number, number],
) {
  const sections = stations.map(([z, w, low, high]) => {
    const h = high - low
    const side: [number, number][] = [
      [0.74 * w, low],
      [0.97 * w, low + h * 0.09],
      [w, low + h * 0.54],
      [0.96 * w, low + h * 0.82],
      [0.76 * w, high - h * 0.03],
      [0.34 * w, high],
    ]
    const profile = side.concat([...side].reverse().map(([x, y]) => [-x, y] as [number, number]))
    return { z, profile }
  })
  add(
    { kind: 'loft', sections, steps: 5, rounding: 4, creaseAngle: 53 },
    material,
    position,
    dimensions,
    [90, 0, 0],
  )
}

shell(
  lacquer,
  [
    [-20, 7, 2.5, 6.2],
    [-19, 8.45, 1.6, 6.7],
    [-13, 8.95, 1.4, 7.1],
    [-6, 8.4, 1.3, 6.5],
    [2, 8.1, 1.3, 6.3],
    [11, 8.85, 1.4, 6.65],
    [16, 8.6, 1.45, 5.9],
    [20, 7.65, 1.8, 4.7],
    [21, 6.6, 2.3, 4.35],
  ],
  [0, -0.5, 4.2],
  [17.9, 5.8, 41],
)
shell(
  glass,
  [
    [-15, 5.2, 5, 6.7],
    [-10, 6.8, 5, 8.7],
    [-5, 6.8, 5, 10.6],
    [-1, 6.6, 5, 10.8],
    [2, 6.55, 5, 10.4],
    [9.5, 6.6, 5, 6.3],
  ],
  [0, 2.75, 7.9],
  [13.7, 5.8, 24.5],
)
shell(
  lacquer,
  [
    [-10, 5, 8.05, 8.9],
    [-5, 5.5, 10.1, 10.95],
    [-1, 5.45, 10.04, 11.15],
    [2, 5, 10, 10.7],
  ],
  [0, 4, 9.73],
  [11, 2.85, 12],
)
box(graphite, [0, -18, 1.56], [15.7, 5.6, 0.6], 0.28)
box(graphite, [0, -20.95, 3.01], [10.8, 0.32, 1.34], 0.15)
for (let i = -1; i <= 1; i++) box(graphite, [0, -21.16, 3 + i * 0.34], [10.3, 0.18, 0.115], 0.05)
for (const side of [-1, 1]) {
  tube(
    lacquer,
    [
      [side * 5.04, -1.82, 10.45],
      [side * 5.68, -4.2, 9.27],
      [side * 6.23, -8.05, 6.27],
    ],
    0.17,
  )
  tube(
    graphite,
    [
      [side * 5.33, 4.55, 10.31],
      [side * 6.15, 4.9, 8.97],
      [side * 6.57, 5.3, 6.18],
    ],
    0.22,
  )
  box(graphite, [side * 8.15, 2.55, 5.02], [0.23, 1.89, 0.26], 0.1)
  box(graphite, [side * 8.09, -0.48, 2.51], [0.29, 12.9, 0.19], 0.085)

  box(graphite, [side * 8.22, 0, 1.66], [0.84, 21, 0.7], 0.28)
  box(graphite, [side * 5.93, -19.76, 4.58], [3.45, 1.24, 0.72], 0.34, [9, 0, side * 12])
  box(pearl, [side * 5.93, -20.33, 4.51], [2.98, 0.22, 0.27], 0.1, [9, 0, side * 12])
  tube(
    lacquer,
    [
      [side * 6.3, -3, 6.45],
      [side * 7.7, -3, 7.1],
    ],
    0.14,
  )
  add('sphere', lacquer, [side * 7.85, -3, 7.18], [1.6, 1.08, 0.72])
  for (const y of [-12.6, 12.3]) {
    const wheel = (material: string, x: number, d: number, depth: number) =>
      add('cylinder', material, [side * x, y, 3.55], [d, d, depth], [0, 90, 0])
    add(
      {
        kind: 'lathe',
        profile: [
          [0, -1],
          [3.1, -1],
          [3.39, -0.93],
          [3.55, -0.7],
          [3.55, 0.7],
          [3.39, 0.93],
          [3.1, 1],
          [0, 1],
        ],
      },
      tires,
      [side * 8.67, y, 3.55],
      [7.1, 7.1, 2.28],
      [0, 90, 0],
    )
    const arch = Array.from({ length: 21 }, (_, i): [number, number, number] => {
      const a = -0.22 + ((Math.PI + 0.44) * i) / 20
      return [side * 8.65, y + 4.07 * Math.cos(a), 3.55 + 4.07 * Math.sin(a)]
    })
    tube(
      lacquer,
      arch,
      arch.map((_, i) => 0.43 + 0.19 * Math.sin((i * Math.PI) / 20)),
    )

    wheel(alloy, 9.82, 5.32, 0.13)
    wheel(graphite, 9.9, 4.88, 0.14)
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI) / 5
      box(alloy, [side * 10, y, 3.55], [0.16, 4.86, 0.23], 0.07, [(a * 180) / Math.PI, 0, 0])
    }
    wheel(graphite, 10.1, 1.37, 0.27)
    wheel(lacquer, 10.26, 0.84, 0.12)
  }
}
light([-24, -18, 35], 30, 18000)
light([27, 15, 22], 16, 12000, '#ffd9bc')
light([10, -30, 12], 22, 4200, '#d8e8ff')
const dir = process.argv[2] ?? '../Meridian'
await mkdir(dir, { recursive: true })
await save(
  [60, -74, 33],
  [0, 0, 4.5],
  35,
  { width: 960, height: 600, samples: Number(process.argv[3] ?? 64), autoExposure: true },
  dir,
)
