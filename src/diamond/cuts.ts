import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'
import { z } from 'zod'
import { serialize } from '../geometry.js'
import type { Geometry } from '../types.js'

export const cutSchema = z.strictObject({
  cut: z.enum(['round', 'oval', 'pear', 'cushion', 'princess', 'emerald']).default('round'),
  tableRatio: z.number().min(0.53).max(0.61).default(0.57),
  crownAngle: z.number().min(28).max(40).default(34.5),
  pavilionAngle: z.number().min(38).max(44).default(40.75),
})

const { sin, cos, PI } = Math
const rim = 0.021
type Facet = (...points: Vector3[]) => void

export function cutGeometry(input: z.input<typeof cutSchema>): Geometry {
  const { cut, tableRatio, crownAngle, pavilionAngle } = cutSchema.parse(input)
  const crown = Math.tan((crownAngle * PI) / 180),
    pavilion = Math.tan((pavilionAngle * PI) / 180)
  // Each optical facet owns its vertices for flat shading.
  const vertices: number[] = [],
    normals: number[] = [],
    indices: number[] = []
  function facet(...points: Vector3[]) {
    const [a, b, c] = points
    const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize()
    const start = vertices.length / 3
    points.forEach((p, i) => {
      vertices.push(...p.toArray())
      normals.push(...n.toArray())
      if (i >= 2) indices.push(start, start + i - 1, start + i)
    })
  }

  if (cut === 'round' || cut === 'oval') brilliant(facet, tableRatio, crown, pavilion, cut === 'oval')
  else fancy(facet, cut, tableRatio, crown, pavilion)
  return serialize(
    new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(vertices, 3))
      .setAttribute('normal', new Float32BufferAttribute(normals, 3))
      .setIndex(indices),
  )
}

function brilliant(facet: Facet, tableRatio: number, crown: number, pavilion: number, oval: boolean) {
  const sectors = oval ? 12 : 8
  const step = PI / sectors,
    width = oval ? 0.7 : 1
  const polar = (r: number, i: number, h: number) =>
    new Vector3(width * r * cos(i * step), r * sin(i * step), h)
  crown *= width
  pavilion *= width
  const table = Array.from({ length: sectors }, (_, i) =>
    polar(tableRatio / 2, 2 * i, rim + crown * (0.5 - tableRatio / 2)),
  )
  // Solve the kite and pavilion main planes at the half-sector azimuth.
  const star = (i: number) => polar(0.397, 2 * i + 1, rim + crown * (0.5 - 0.397 * cos(step)))
  const lower = (i: number) => polar(0.12, 2 * i + 1, -rim - pavilion * (0.5 - 0.12 * cos(step)))
  const tip = new Vector3(0, 0, -rim - 0.5 * pavilion)
  facet(...table)
  for (let i = 0; i < sectors; i++) {
    const j = i * 2
    facet(table[i], star(i), table[(i + 1) % sectors])
    facet(table[i], star(i - 1), polar(0.5, j, rim), star(i))
    facet(tip, lower(i), polar(0.5, j, -rim), lower(i - 1))
    for (const k of [j, j + 1]) {
      // Intersect each half-facet plane with the unscaled circular girdle at five points.
      const edge = (apex: Vector3, h: number) => {
        const chord = 0.5 * cos(step / 2)
        const slope =
          (apex.z - h) /
          ((apex.x / width) * cos((k + 0.5) * step) + apex.y * sin((k + 0.5) * step) - chord)
        return Array.from({ length: 5 }, (_, m) =>
          polar(0.5, k + m / 4, h + slope * (0.5 * cos((m / 4 - 0.5) * step) - chord)),
        )
      }
      const top = edge(star(i), rim),
        bottom = edge(lower(i), -rim)
      facet(star(i), ...top)
      for (let m = 0; m < 4; m++) facet(top[m], bottom[m], bottom[m + 1], top[m + 1])
      facet(lower(i), ...bottom.reverse())
    }
  }
}

type FancyCut = Exclude<z.output<typeof cutSchema>['cut'], 'round' | 'oval'>

function outline(cut: FancyCut): Vector3[] {
  const point = (x: number, y: number) => new Vector3(x, y, 0)
  switch (cut) {
    case 'princess':
      return [point(1, 1), point(-1, 1), point(-1, -1), point(1, -1)]
    case 'emerald':
      return [
        point(1, 1.1),
        point(0.65, 1.45),
        point(-0.65, 1.45),
        point(-1, 1.1),
        point(-1, -1.1),
        point(-0.65, -1.45),
        point(0.65, -1.45),
        point(1, -1.1),
      ]
    case 'pear':
      // Tangents from the point meet the rounded end at y = 1/2 above its center.
      return [
        point(0, 1.5),
        ...Array.from({ length: 13 }, (_, i) => {
          const t = (5 * PI) / 6 + (i * PI) / 9
          return point(cos(t), sin(t) - 0.5)
        }),
      ]
    case 'cushion':
      return Array.from({ length: 12 }, (_, i) => {
        const t = (i * PI) / 6
        const r = (cos(t) ** 4 + sin(t) ** 4) ** -0.25
        return point(r * cos(t), r * sin(t))
      })
  }
}

function fancy(facet: Facet, cut: FancyCut, ratio: number, crown: number, pavilion: number) {
  const shape = outline(cut)
  const diameter = Math.max(...shape.flatMap((a) => shape.map((b) => a.distanceTo(b))))
  // Angles describe the slope across the short axis, before clipping the corners.
  const radius = 1 / diameter
  const level = (scale: number, z: number) =>
    shape.map((p) =>
      p
        .clone()
        .multiplyScalar(radius * scale)
        .setZ(z),
    )
  const upper = (s: number) => level(s, rim + crown * radius * (1 - s))
  const lower = (s: number) => level(s, -rim - pavilion * radius * (1 - s))
  const table = upper(ratio),
    top = upper(1),
    bottom = lower(1)
  facet(...table)
  function band(high: Vector3[], low: Vector3[]) {
    high.forEach((p, i) => {
      const j = (i + 1) % high.length
      facet(p, low[i], low[j], high[j])
    })
  }
  if (cut === 'emerald') {
    // Parallel steps get steeper toward the girdle. End on a short keel.
    const shoulder = (s: number, lift: number) => level(s, rim + crown * radius * (1 - s + lift))
    const step = (s: number, drop: number) => level(s, -rim - pavilion * radius * (1 - s + drop))
    const levels = [
      table,
      shoulder(0.74, 0.035),
      shoulder(0.88, 0.028),
      top,
      bottom,
      step(0.78, 0.045),
      step(0.54, 0.06),
      step(0.28, 0.045),
    ]
    for (let i = 1; i < levels.length; i++) band(levels[i - 1], levels[i])
    const base = levels.at(-1)!
    const keel = shape.map(
      (p) => new Vector3(0, Math.sign(p.y) * 0.45 * radius, -rim - pavilion * radius),
    )
    base.forEach((p, i) => {
      const j = (i + 1) % base.length
      facet(p, keel[i], base[j])
      if (keel[i].y !== keel[j].y) facet(keel[i], keel[j], base[j])
    })
    return
  }

  band(top, bottom)
  // Stagger the stars and lower halves midway between the radial ribs.
  function row(inner: Vector3[], outer: Vector3[], middle: Vector3[], down: boolean) {
    const face: Facet = (...points) => facet(...(down ? points.reverse() : points))
    outer.forEach((p, i) => {
      const j = (i + 1) % outer.length
      const star = middle[i].clone().lerp(middle[j], 0.5)
      face(inner[i], p, star)
      face(star, p, outer[j])
      face(inner[j], star, outer[j])
      if (inner[i] !== inner[j]) face(inner[i], star, inner[j])
    })
  }
  row(table, top, level(0.8, rim + crown * radius * 0.24), false)
  const tip = lower(0)[0]
  const culet = shape.map(() => tip)
  if (cut === 'princess') {
    const chevron = lower(0.54)
    row(chevron, bottom, level(0.78, -rim - pavilion * radius * 0.26), true)
    row(culet, chevron, level(0.3, -rim - pavilion * radius * 0.74), true)
  } else row(culet, bottom, level(0.27, -rim - pavilion * radius * 0.77), true)
}
