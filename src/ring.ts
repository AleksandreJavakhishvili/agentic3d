import { serialize } from './geometry.js'
import { BufferGeometry, Float32BufferAttribute, LatheGeometry, Matrix4, Vector2, Vector3 } from 'three'
import { z } from 'zod'
import type { Geometry, Model } from './types.js'

export const ringParameters = z.strictObject({
  innerDiameter: z.number().min(14).max(22).default(16.5),
  bandWidth: z.number().min(2.4).max(2.65).default(2.46),
  tableRatio: z.number().min(0.53).max(0.61).default(0.57),
  beadRadius: z.number().min(0.22).max(0.26).default(0.24),
})

const { sin, cos, PI } = Math
const arc = 1.54

// Unit diameter, table up. Each optical facet owns its vertices, including
// the subdivisions along the scalloped edges of the girdle.
function brilliant(tableRatio: number) {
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
  const step = PI / 8,
    rim = 0.021
  const polar = (r: number, i: number, h: number) => new Vector3(r * cos(i * step), r * sin(i * step), h)
  const crown = Math.tan((34.5 * PI) / 180),
    pavilion = Math.tan((40.75 * PI) / 180)
  const table = Array.from({ length: 8 }, (_, i) =>
    polar(tableRatio / 2, 2 * i, rim + crown * (0.5 - tableRatio / 2)),
  )
  // Solve the kite and pavilion main planes at the half-sector azimuth.
  const star = (i: number) => polar(0.397, 2 * i + 1, rim + crown * (0.5 - 0.397 * cos(step)))
  const lower = (i: number) => polar(0.12, 2 * i + 1, -rim - pavilion * (0.5 - 0.12 * cos(step)))
  const tip = new Vector3(0, 0, -rim - 0.5 * pavilion)
  facet(...table)
  for (let i = 0; i < 8; i++) {
    const j = i * 2
    facet(table[i], star(i), table[(i + 1) % 8])
    facet(table[i], star(i - 1), polar(0.5, j, rim), star(i))
    facet(tip, lower(i), polar(0.5, j, -rim), lower(i - 1))
    for (const k of [j, j + 1]) {
      // Intersect each half-facet plane with a circular girdle at five points.
      const edge = (apex: Vector3, h: number) => {
        const chord = 0.5 * cos(step / 2)
        const slope =
          (apex.z - h) / (apex.x * cos((k + 0.5) * step) + apex.y * sin((k + 0.5) * step) - chord)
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
  return serialize(
    new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(vertices, 3))
      .setAttribute('normal', new Float32BufferAttribute(normals, 3))
      .setIndex(indices),
  )
}

// Sweep a rolled edge around both boundaries of the band. The outer
// boundary steps inward under the stones, leaving a continuous comfort rim.
function shank(inner: number, half: number) {
  const vertices: number[] = [],
    normals: number[] = [],
    indices: number[] = []
  const lip = inner + 0.4,
    back = inner + 2.2
  const bevel = 0.082,
    shoulder = 0.14
  type Sample = [number, number, number] // azimuth, radius, normal angle from radial
  const outline: Sample[] = []
  function circle(start: number, end: number, r: number, n: number) {
    for (let i = 0; i <= n; i++) outline.push([start + ((end - start) * i) / n, r, 0])
  }
  const a = arc - shoulder / lip,
    b = arc + shoulder / back
  circle(-a, a, lip, 160)
  const turn: Sample[] = []
  for (let i = 1; i <= 12; i++) {
    const u = (i * PI) / 24
    turn.push([a + (sin(u) * shoulder) / lip, lip + shoulder * (1 - cos(u)), -u])
  }
  for (let i = 12; i > 0; i--) {
    const u = (i * PI) / 24
    turn.push([b - (sin(u) * shoulder) / back, back - shoulder * (1 - cos(u)), -u])
  }
  outline.push(...turn)
  circle(b, 2 * PI - b, back, 192)
  for (const [t, r, u] of turn.reverse()) outline.push([-t, r, -u])
  const steps = 8
  function strip(samples: Sample[], height: number, round: number) {
    const base = vertices.length / 3
    const count = 2 * (steps + 1)
    samples.forEach(([t, r, u], i) => {
      const nx = sin(t + u),
        ny = -cos(t + u)
      for (const side of [-1, 1]) {
        for (let k = 0; k <= steps; k++) {
          const angle = ((side < 0 ? k - steps : k) * PI) / (2 * steps)
          const inset = round * (1 - cos(angle))
          vertices.push(
            r * sin(t) - nx * inset,
            -r * cos(t) - ny * inset,
            side * (height - round) + round * sin(angle),
          )
          normals.push(nx * cos(angle), ny * cos(angle), sin(angle))
        }
      }
      for (let k = 1; k < count; k++) {
        const p = base + i * count + k - 1,
          q = base + ((i + 1) % samples.length) * count + k - 1
        indices.push(p, q, q + 1, p, q + 1, p + 1)
      }
    })
    return (i: number, side: number) => base + i * count + (side > 0 ? count - 1 : 0)
  }
  function band(samples: Sample[], radius: number, height: number, round: number) {
    const outside = strip(samples, height, round)
    // Lead the shoulder slightly on the bore so the flat lands fan out without folding.
    const bore = strip(
      samples
        .map(
          ([t], i) =>
            [t + 0.021 * sin(t) + (samples[i - 1]?.[0] === t ? 0.00004 : 0), radius, PI] as Sample,
        )
        .reverse(),
      height,
      round,
    )
    const n = samples.length
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      for (const side of [-1, 1]) {
        const p = outside(i, side),
          q = outside(j, side),
          s = bore(n - 1 - i, side),
          t = bore(n - 1 - j, side)
        indices.push(...(side > 0 ? [p, q, t, p, t, s] : [p, t, q, p, s, t]))
      }
    }
  }
  band(outline, inner, half, bevel)
  // Low central rail ties the shared claws to the inside rim.
  band(
    Array.from({ length: 320 }, (_, i) => [(2 * PI * i) / 320 - a, inner + 1.07, 0]),
    inner + 0.32,
    0.23,
    0.055,
  )
  return serialize(
    new BufferGeometry()
      .setAttribute('position', new Float32BufferAttribute(vertices, 3))
      .setAttribute('normal', new Float32BufferAttribute(normals, 3))
      .setIndex(indices),
  )
}

function claw() {
  const profile = [
    new Vector2(0, 0),
    new Vector2(0.86, 0),
    new Vector2(0.9, 0.06),
    new Vector2(0.74, 0.42),
    new Vector2(0.96, 0.68),
  ]
  for (let i = 0; i <= 10; i++) {
    const t = (i * PI) / 20
    profile.push(new Vector2(cos(t), 0.76 + 0.24 * sin(t)))
  }
  const g = new LatheGeometry(profile, 32).rotateX(PI / 2)
  // Remove collapsed triangles at the two poles.
  const stride = profile.length,
    tri = []
  for (let i = 0; i < 32; i++)
    for (let j = 0; j < stride - 1; j++) {
      const p = i * stride + j,
        q = p + stride
      if (j > 0) tri.push(p, q, p + 1)
      if (j < stride - 2) tri.push(q, q + 1, p + 1)
    }
  return serialize(g.setIndex(tri))
}

export function ring(params: Record<string, number>): Model {
  const { innerDiameter, bandWidth, tableRatio, beadRadius } = ringParameters.parse(params)
  const inner = innerDiameter / 2,
    half = bandWidth / 2
  const objects: Model['objects'] = {
    shank: { mesh: 'shank', material: 'metal', matrix: new Matrix4().toArray() },
  }
  const model: Model = {
    meshes: { shank: shank(inner, half), brilliant: brilliant(tableRatio), claw: claw() },
    objects,
  }
  function place(
    name: string,
    mesh: 'brilliant' | 'claw',
    t: number,
    r: number,
    z: number,
    tilt: number,
    width: number,
    length: number,
    spin = 0,
  ) {
    const matrix = new Matrix4()
      .makeRotationZ(t)
      .multiply(new Matrix4().makeRotationX(tilt))
      .multiply(new Matrix4().makeRotationZ(spin))
      .scale(new Vector3(width, width, length))
      .setPosition(r * sin(t), -r * cos(t), z)
    objects[name] = {
      mesh,
      material: mesh === 'brilliant' ? 'stone' : 'metal',
      matrix: matrix.toArray(),
    }
  }
  for (const side of [0, 1, -1]) {
    const row = side === 0 ? 'face' : side > 0 ? 'upper' : 'lower'
    const r = inner + (side ? 1.28 : 2.04)
    const count = Math.round((2 * arc * r) / (side ? 1.84 : 2.11))
    const pitch = (2 * arc) / count
    const d = Math.min(side ? 1.735 : 2.05, 2 * (r - 0.05) * sin(pitch / 2) * 0.975)
    const tilt = side > 0 ? 0.045 : side < 0 ? PI - 0.045 : PI / 2
    for (let i = 0; i <= count; i++) {
      const t = i * pitch - arc
      if (i < count)
        place(`${row}-${i}`, 'brilliant', t + pitch / 2, r, side * (half + 0.02), tilt, d, d, i * 0.371)
      for (const sign of [-1, 1]) {
        const id = `${row}-${i}-${sign > 0 ? 'a' : 'b'}`
        if (side) {
          place(id, 'claw', t, r + sign * 0.515, side * 0.13, tilt, beadRadius * 0.91, half + 0.085)
        } else {
          place(id, 'claw', t, inner + 0.86, sign * 0.64, tilt, beadRadius, 1.41)
          place(id + '-bridge', 'claw', t, inner + 0.31, sign * 0.34, tilt, 0.265, 1.27)
        }
      }
    }
  }
  return model
}
