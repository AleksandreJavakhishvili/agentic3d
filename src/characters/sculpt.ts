import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'
import { assetPlacement } from '../assets.js'
import { sweepPlacement } from '../modeling.js'
import type { Scene } from '../types.js'

export type P = [number, number, number]
export type Space = (x: number, y: number, z: number) => P
type Row = [number, number, number, number, number]
const { sin, cos, PI, abs } = Math
const tau = 2 * PI
const vec = (v: Vector3): P => [v.x, v.y, v.z]
const pow = (x: number, n: number) => Math.sign(x) * abs(x) ** n

// Cubic interpolation of anatomical stations. Ends clamp to the last measured section.
export function sample(rows: number[][], z: number) {
  let i = 0
  while (i < rows.length - 2 && rows[i + 1][0] < z) i++
  const a = rows[Math.max(i - 1, 0)],
    b = rows[i],
    c = rows[i + 1],
    d = rows[Math.min(i + 2, rows.length - 1)]
  const t = Math.min(1, Math.max(0, (z - b[0]) / (c[0] - b[0])))
  return b.map(
    (v, k) =>
      v +
      (c[k] - v) * t * t * (3 - 2 * t) +
      t * (1 - t) * ((1 - t) * (c[k] - a[k]) - t * (d[k] - v)) * 0.5,
  )
}

export type CharacterAssembly = Required<Pick<Scene, 'parts' | 'assets' | 'shapes'>>
// Work in a right-handed local frame. Mirroring reverses the ring parameter
// so triangles stay outward. Angles are radians and scale converts to mm.
export function characterSculpt(
  { parts, assets, shapes }: CharacterAssembly,
  options: { prefix: string; mirror?: boolean; scale?: number; origin?: P },
) {
  let { prefix, mirror = false, scale = 1, origin = [0, 0, 0] } = options
  if (!Number.isFinite(scale) || scale <= 0 || !origin.every(Number.isFinite))
    throw Error('Invalid character placement')
  const sign = mirror ? -1 : 1
  function key(label: string) {
    const base = prefix + '_' + label
    let id = base
    for (let i = 2; parts[id] || assets[id] || shapes[id]; i++) id = base + i
    return id
  }
  const world: Space = (x, y, z) => [
    origin[0] + sign * x * scale,
    origin[1] + y * scale,
    origin[2] + z * scale,
  ]
  function space(x: number, y: number, z: number, yaw = 0, pitch = 0, roll = 0): Space {
    return (a, b, c) => {
      const v = cos(roll) * b - sin(roll) * c,
        w = sin(roll) * b + cos(roll) * c
      const u = cos(pitch) * a + sin(pitch) * w
      return world(
        x + cos(yaw) * u - sin(yaw) * v,
        y + sin(yaw) * u + cos(yaw) * v,
        z + cos(pitch) * w - sin(pitch) * a,
      )
    }
  }
  // Closed, sculptable lofts for surfaces with concavities such as orbits and palm folds.
  function sculpt(label: string, m: string, n: number, h: number, f: (a: number, t: number) => P) {
    if (!Number.isInteger(n) || n < 3 || !Number.isInteger(h) || h < 1 || n * (h + 1) > 99000)
      throw Error('Invalid sculpt resolution')
    const positions: number[] = [],
      indices: number[] = []
    for (let j = 0; j <= h; j++)
      for (let i = 0; i < n; i++) {
        positions.push(...f((sign * i * tau) / n, j / h))
        const a = j * n + i,
          b = j * n + ((i + 1) % n)
        if (j) indices.push(a - n, b - n, a, a, b - n, b)
      }
    for (const row of [0, h]) {
      const center = new Vector3()
      for (let i = 0; i < n; i++) center.add(new Vector3().fromArray(positions, 3 * (row * n + i)))
      const k = positions.length / 3
      positions.push(...vec(center.divideScalar(n)))
      for (let i = 0; i < n; i++) {
        const a = row * n + i,
          b = row * n + ((i + 1) % n)
        indices.push(k, row ? a : b, row ? b : a)
      }
    }
    if (!positions.every(Number.isFinite)) throw Error('Invalid sculpt position: ' + label)
    const g = new BufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(positions, 3))
    g.setIndex(indices)
    g.computeVertexNormals()
    const id = key(label)
    assets[id] = { positions, indices, normals: Array.from(g.getAttribute('normal').array) }
    parts[id] = { shape: 'mesh', material: m, asset: id, ...assetPlacement(positions) }
    return id
  }
  function form(s: Space, label: string, m: string, rows: Row[], power = 1, n = 28, steps = 3) {
    if (
      rows.length < 2 ||
      rows.some(
        ([z, x, y, w, d], i) =>
          !(w > 0 && d > 0) || !Number.isFinite(z + x + y + w + d) || (i > 0 && z <= rows[i - 1][0]),
      )
    )
      throw Error('Expected increasing stations with positive radii: ' + label)
    return sculpt(label, m, n, (rows.length - 1) * steps, (a, t) => {
      const z = rows[0][0] + t * (rows.at(-1)![0] - rows[0][0])
      const [, x, y, w, d] = sample(rows, z)
      return s(x + w * pow(cos(a), power), y + d * pow(sin(a), power), z)
    })
  }
  function oval(s: Space, label: string, m: string, [x, y, z]: P, [w, d, h]: P, tilt = 0, n = 14) {
    return sculpt(label, m, n, Math.ceil(n * 0.6), (a, t) => {
      const b = (t - 0.5) * 3.04,
        u = w * cos(a) * cos(b),
        v = h * sin(b)
      return s(
        x + u * cos(tilt) + v * sin(tilt),
        y + d * sin(a) * cos(b),
        z + v * cos(tilt) - u * sin(tilt),
      )
    })
  }
  function stroke(s: Space, label: string, m: string, path: P[], r: number | number[], segments = 10) {
    const id = key(label)
    const shape = {
      kind: 'sweep' as const,
      path: path.map((p) => s(...p)),
      radius: typeof r === 'number' ? r * scale : r.map((v): [number, number] => [v * scale, v * scale]),
      segments,
    }
    shapes[id] = shape
    parts[id] = { shape: 'procedural', asset: id, material: m, ...sweepPlacement(shape) }
  }

  return {
    group(name: string) {
      prefix = name
    },
    space,
    world,
    sculpt,
    form,
    oval,
    stroke,
    key,
  }
}
