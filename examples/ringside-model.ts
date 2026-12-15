import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'
import { assetPlacement } from '../src/assets.js'
import { sweepPlacement } from '../src/modeling.js'
import type { Scene } from '../src/types.js'

type P = [number, number, number]
type Space = (x: number, y: number, z: number) => P
type Row = [number, number, number, number, number]
const { sin, cos, PI, abs, sqrt, exp } = Math
const tau = 2 * PI
const vec = (v: Vector3): P => [v.x, v.y, v.z]
const bell = (x: number) => exp(-x * x)
const pow = (x: number, n: number) => Math.sign(x) * abs(x) ** n

// Cubic interpolation of anatomical stations. Ends clamp to the last measured section.
function sample(rows: number[][], z: number) {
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

export function ringsideModel(): Scene {
  const parts: NonNullable<Scene['parts']> = {},
    shapes: NonNullable<Scene['shapes']> = {},
    assets: NonNullable<Scene['assets']> = {},
    materials: Scene['materials'] = {}
  function mat(id: string, color: string, roughness = 0.46) {
    materials[id] = { kind: 'matte', color, roughness }
    return id
  }
  const chalk = mat('ivory', '#fff2d6'),
    tape = mat('linen', '#d2c2aa', 0.72),
    ink = mat('indiaInk', '#100c15'),
    hair = mat('obsidian', '#201b25', 0.38),
    shine = mat('water', '#ffeed3', 0.12),
    navy = mat('midnight', '#15172a', 0.56)
  for (const side of ['L', 'R']) {
    const left = side === 'L',
      sign = left ? 1 : -1
    const color = (name: string, l: string, r: string, roughness?: number) =>
      mat(side + name, left ? l : r, roughness)
    const skin = color('skin', '#cc7047', '#80402e', 0.41),
      warm = color('flush', '#bb5839', '#713327'),
      shadow = color('umber', '#84392c', '#461f1c'),
      lip = color('lip', '#a4443c', '#71312e'),
      fade = color('fade', '#462527', '#302025'),
      leather = color('leather', '#db102a', '#124ce7', 0.29),
      dark = color('welt', '#780e24', '#0a227b', 0.36),
      bright = color('flare', '#ff412e', '#388dff', 0.31),
      iris = color('iris', '#73401c', '#583020')
    let group = side + 'body'
    function key(label: string) {
      const base = group + '_' + label
      let id = base
      for (let i = 2; parts[id]; i++) id = base + i
      return id
    }
    const world: Space = (x, y, z) => [sign * x, y, z]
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
      const g = new BufferGeometry()
      g.setAttribute('position', new Float32BufferAttribute(positions, 3))
      g.setIndex(indices)
      g.computeVertexNormals()
      const id = key(label)
      assets[id] = { positions, indices, normals: Array.from(g.getAttribute('normal').array) }
      parts[id] = { shape: 'mesh', material: m, asset: id, ...assetPlacement(positions) }
    }
    function form(s: Space, label: string, m: string, rows: Row[], power = 1, n = 28, steps = 3) {
      sculpt(label, m, n, (rows.length - 1) * steps, (a, t) => {
        const z = rows[0][0] + t * (rows.at(-1)![0] - rows[0][0])
        const [, x, y, w, d] = sample(rows, z)
        return s(x + w * pow(cos(a), power), y + d * pow(sin(a), power), z)
      })
    }
    function oval(s: Space, label: string, m: string, [x, y, z]: P, [w, d, h]: P, tilt = 0, n = 14) {
      sculpt(label, m, n, Math.ceil(n * 0.6), (a, t) => {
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
        radius: typeof r === 'number' ? r : r.map((v): [number, number] => [v, v]),
        segments,
      }
      shapes[id] = shape
      parts[id] = { shape: 'procedural', asset: id, material: m, ...sweepPlacement(shape) }
    }
    // Torso faces three quarters. The nearer shoulder is drawn back under the jaw.
    const yaw = left ? -0.81 : -0.9
    const body = space(-116, 5, 0, yaw)
    const ribs = [
      [53, 0, 16, 24],
      [78, 0, 18, 27],
      [92, 1, 19, 28],
      [110, 2, 21, 32],
      [125, 2, 24, 37],
      [139, 1, 26, 40],
      [149, 0, 23, 41],
      [156, -1, 19, 35],
      [163, 4, 14, 18],
      [168, 10, 8, 8],
      [177, 16, 3, 3],
    ]
    sculpt('torso', skin, 80, 68, (a, t) => {
      const z = 53 + t * 124
      const [, x, w, d] = sample(ribs, z),
        y = d * sin(a),
        v = abs(y)
      const pec = 5.7 * bell(((z - 139 - 0.09 * v) / 13) ** 3) * bell(((v - 17) / 16) ** 2)
      const absPad =
        (bell((z - 118) / 5.6) + bell((z - 106) / 6) + bell((z - 93) / 7)) * bell((v - 8) / 7)
      const relief =
        pec +
        3 * absPad -
        1.3 * bell(v / 1.8) * bell((z - 120) / 34) +
        2.7 * bell((v - 23 + (123 - z) * 0.32) / 4) * bell((z - 108) / 18)
      return body(x + w * cos(a) + Math.max(0, cos(a)) * relief, y, z)
    })
    const neck = space(-107, 3, 159, -0.25, 0.5)
    form(neck, 'neck', skin, [
      [-17, 0, 0, 14, 18],
      [-5, 0, 0, 15, 16],
      [12, 0, 0, 13.4, 13.3],
      [29, 0, 0, 12, 12],
      [35, 0, 0, 8, 10],
    ])
    for (const q of [-1, 1]) {
      oval(body, 'trap', skin, [-3, q * 19, 154], [13, 22, 8], 0, 22)
      stroke(
        world,
        'tendon',
        skin,
        [
          [-98, q * 10 + 2, 184],
          [-100, q * 11 + 2, 170],
          [-98, q * 7 + 2, 161],
          [-97, q * 4 + 2, 155],
        ],
        [1, 2.6, 1.9, 0.35],
      )
      stroke(
        body,
        'clavicle',
        skin,
        [
          [21, q * 2, 151],
          [20, q * 12, 153],
          [16, q * 23, 154],
          [10, q * 34, 151],
        ],
        [0.35, 1.65, 1.8, 0.4],
      )
    }
    // The satin skirt and waistband follow a slightly wider hip line.
    group = side + 'trunks'
    sculpt('satin', left ? dark : navy, 88, 20, (a, t) => {
      const fold = (1 - t * 0.7) * (1.2 * sin(19 * a + t) + 0.65 * sin(31 * a - 2 * t))
      return body((24 - 4 * t + fold) * cos(a), (37 - 7 * t + fold) * sin(a), 41 + 34 * t)
    })
    function band(label: string, m: string, z: number, h: number, w: number, d: number) {
      const id = key(label)
      shapes[id] = {
        kind: 'loft',
        steps: 2,
        rounding: 2,
        creaseAngle: 52,
        sections: [0, 0.2, 0.8, 1].map((t) => ({
          z: h * t,
          profile: Array.from({ length: 20 }, (_, i): [number, number] => {
            const k = t === 0 || t === 1 ? 0.98 : 1
            return [w * cos((i * tau) / 20) * k, d * sin((i * tau) / 20) * k]
          }),
        })),
      }
      parts[id] = {
        shape: 'procedural',
        asset: id,
        material: m,
        dimensions: [w * 2, d * 2, h],
        position: body(0, 0, z),
        rotation: [0, 0, (sign * yaw * 180) / PI],
      }
    }
    band('belt', chalk, 78, 12, 21.8, 31)
    for (const z of [73.4, 76, 81, 83])
      band('rib', z === 76 || z === 81 ? tape : leather, z, 1, 22, 31.3)
    for (const q of [-1, 1])
      for (const j of [-1, 0, 1]) {
        stroke(
          body,
          'stripe',
          j ? chalk : leather,
          [
            [j * 4, q * 36, 41],
            [j * 4, q * 34, 54],
            [j * 4, q * 30, 73],
          ],
          j ? 1.25 : 3,
        )
      }

    for (const near of [true, false]) {
      const tag = near ? 'Near' : 'Far'
      group = side + 'arm' + tag
      const shoulder: P = near ? [-136, -28, 145] : [-82, 24, 146]
      const elbow: P = near ? [-94, -49, left ? 99 : 103] : [-42, 13, left ? 111 : 105]
      const fist: P = near ? [-52, -41, left ? 160 : 163] : [-23, 6, left ? 172 : 169]
      function axis(from: P, to: P) {
        const v = new Vector3(...to).sub(new Vector3(...from)),
          len = v.length()
        const pitch = Math.atan2(v.x, v.z),
          roll = -Math.asin(v.y / len)
        return { s: space(...from, 0, pitch, roll), len }
      }
      const upper = axis(elbow, shoulder),
        u = upper.s,
        h = upper.len
      form(
        u,
        'upper',
        skin,
        [
          [-11, 0, 0, 3, 3],
          [-8, 0, 0, 9, 9],
          [4, 0, 0, 12, 12],
          [0.34 * h, -1, 0, 15, 14],
          [0.6 * h, -0.8, 0, 16.8, 15],
          [h - 7, 0, 0, 15, 16],
          [h + 7, 0, 0, 10, 11],
          [h + 13, 0, 0, 2, 2],
        ],
        1,
        32,
        5,
      )
      oval(u, 'deltoid', skin, [0, 0, h - 3], [19, 19, 22], 0.15, 32)
      oval(u, 'biceps', skin, [9, -1, h * 0.46], [10, 13, 23], -0.05, 26)
      oval(u, 'triceps', skin, [-8, -3, h * 0.51], [10, 12, 24], 0.04, 24)
      const lower = axis(elbow, fist),
        l = lower.len
      const arm: Space = (x, y, z) => lower.s(x, y, z + l)
      form(
        arm,
        'forearm',
        skin,
        [
          [-l - 10, 0, 0, 2, 2],
          [-l - 7, 0, 0, 8, 8],
          [-l, 0, 0, 12, 12],
          [13 - l, 0.4, 0, 14.8, 14],
          [23 - l, 1, 0, 13.8, 13.4],
          [-34, 0, 0, 10, 10],
          [-21, 0, 0, 9, 9],
          [-16, 0, 0, 8, 8],
        ],
        1,
        32,
        5,
      )
      oval(arm, 'flexor', skin, [-7, -4, 18 - l], [8, 9, 21], 0.11, 24)
      if (near) {
        for (const [x, y, z] of [
          [-7, -17.7, h],
          [3, -18.6, h - 5],
          [5, -18, h - 7],
          [10, -15.4, h + 3],
          [-9, -16.2, h - 12],
          [0, -18.8, h + 1],
        ])
          oval(u, 'sweat', shine, [x, y, z], [0.42, 0.38, 0.77], 0.3, 10)
        stroke(
          u,
          'vein',
          warm,
          [
            [11, -13, h - 19],
            [9, -14, h - 27],
            [6, -13, h - 33],
            [3, -13, h - 35],
            [4, -12, h - 43],
          ],
          [0.12, 0.48, 0.46, 0.32, 0.08],
        )
      }
      group = side + 'glove' + tag
      function cuff(label: string, m: string, z: number, b: number, r: number, d = r) {
        form(
          arm,
          label,
          m,
          [
            [z, 0, 0, r - 0.7, d - 0.7],
            [z + 0.22 * b, 0, 0, r, d],
            [z + 0.78 * b, 0, 0, r, d],
            [z + b, 0, 0, r - 0.7, d - 0.7],
          ],
          0.85,
          24,
          2,
        )
      }
      cuff('wrap', tape, -40, 12, 11.8)
      for (let i = 0; i < 4; i++) cuff('tape', chalk, -40 + i * 2.45, 2.28, 12.15 - 0.11 * i)
      cuff('strap', dark, -31.7, 16, 14, 14.3)
      cuff('leather', leather, -30, 13, 14.4, 14.7)
      for (const z of [-31, -18]) cuff('piping', chalk, z, 1.25, 14.5, 14.9)
      for (const i of [-1, 1])
        stroke(
          arm,
          'slash',
          chalk,
          [
            [i * 3 - 3, -14, -27.5],
            [i * 3, -14.8, -24],
            [i * 3 + 3, -14, -20.5],
          ],
          [1.1, 1.4, 1.1],
        )
      form(
        arm,
        'knuckles',
        leather,
        [
          [-19, 1, 0, 11, 12],
          [-13, 2, 0, 13, 15],
          [-5, 2, 0, 15, 17],
          [4, 1, 0, 16, 17.7],
          [11, 0, 0, 15, 17.3],
          [16, -1, 0, 12, 14.8],
          [19, -2, 0, 7, 10],
          [20, -2, 0, 2, 3],
        ],
        0.78,
        40,
        5,
      )
      form(
        arm,
        'curl',
        dark,
        [
          [-11, -10, 0, 3, 8],
          [-6, -12, 0, 5, 13],
          [3, -12, 0, 6, 14],
          [11, -10, 0, 5, 13],
          [15, -8, 0, 3, 8],
        ],
        0.82,
      )
      const thumb = near ? 1 : -1
      oval(arm, 'thumb', leather, [-12, thumb * 10, -3], [8, 8, 14], -0.47, 26)
      stroke(
        arm,
        'thumbSeam',
        chalk,
        [
          [-11, thumb * 15, -13],
          [-15, thumb * 16, -6],
          [-18, thumb * 15, 0],
          [-19, thumb * 13, 5],
          [-17, thumb * 10, 9],
        ],
        [0.15, 0.51, 0.6, 0.5, 0.1],
      )
      for (const q of [-1, 1]) {
        const seam: P[] = [
          [-6, q * 12.3, -16],
          [-6, q * 14.6, -9],
          [-7, q * 15.8, 0],
          [-8, q * 15.7, 8],
          [-8, q * 15.5, 11],
          [-8, q * 14.65, 14],
          [-8, q * 13.15, 16],
          [-8, q * 11.5, 17.4],
          [-8, q * 8.8, 18.6],
          [-8, q * 5, 19.1],
          [-8, 0, 19.25],
        ]
        stroke(arm, 'welt', dark, seam, 0.68)
        stroke(
          arm,
          'stitch',
          bright,
          seam.map(([x, y, z]): P => [x + 1.1, y * 1.012, z + 0.15]),
          0.36,
        )
      }
    }

    group = side + 'head'
    const head = space(-90, 0, 192, left ? -0.46 : -0.52, left ? 0.18 : 0.13)
    // Sagittal profile. The jaw hinges well behind the chin. The cheek, socket,
    // brow ridge and nasal bridge are displacements of the same continuous skin.
    const skull = [
      [-23, 11, 14, 3],
      [-22, 6, 16, 6],
      [-20, 1, 17.2, 8],
      [-17, -6, 16, 11],
      [-14, -11, 16.6, 13.2],
      [-10, -14, 16.8, 14.2],
      [-6, -18, 16.2, 15],
      [0, -20, 16.8, 15.8],
      [5, -20, 17.8, 15.6],
      [11, -18, 16.4, 15],
      [16, -14, 13.8, 12.5],
      [20, -9, 8, 8],
      [22, -3, 2, 2],
    ]
    function section(z: number) {
      const [, back, front, w] = sample(skull, z)
      return { back, front, w: w * (left ? 1 : 1.045) }
    }
    function plane(z: number, y: number) {
      const { front, w } = section(z),
        v = abs(y)
      const f = front * Math.max(0, 1 - (v / w) ** 2.45) ** 0.48
      const eye = 1.85 * bell((v - 6.6) / 4) * bell((z - 1.65) / 2.35)
      const brow = 1.38 * bell((v - 6) / 5) * bell((z - 3.2 - 0.24 * v) / 1.65)
      const cheek = 1.65 * bell((v - 9) / 4.1) * bell((z + 3) / 3.25)
      const nose = sample(
        [
          [-10, 0],
          [-8, 1],
          [-7, 4.7],
          [-5.8, left ? 7 : 6],
          [-4.6, 6.5],
          [0, 2.7],
          [4, 0.5],
          [7, 0],
        ],
        z,
      )[1]
      return (
        f -
        eye +
        brow +
        cheek +
        nose * bell(v / (1.95 + (left ? 0.86 : 1.45) * bell((z + 6) / 2))) +
        1.3 * bell((v - 3) / 1.55) * bell((z + 6.7) / 1.45)
      )
    }
    sculpt('face', skin, 104, 92, (a, t) => {
      const z = -23 + t * 45,
        { back, w } = section(z)
      const mid = Math.max(0, back + 0.15),
        y = w * sin(a)
      const x =
        cos(a) < 0
          ? mid + (mid - back) * cos(a)
          : plane(z, y) + mid * (1 - Math.max(0, 1 - abs(sin(a)) ** 2.45) ** 0.48)
      return head(x, y, z)
    })
    const on = (v: number, z: number, offset = 0): P => [plane(z, v) + offset, v, z]
    function line(label: string, m: string, p: P[], r: number[]) {
      stroke(
        head,
        label,
        m,
        p.map(([y, z, o]) => on(y, z, o)),
        r,
      )
    }
    for (const q of [-1, 1]) {
      const patch = (y: number, z: number, o: number): P => [
        (q < 0 ? 17.94 : 17.13) - 0.46 * (abs(y) - 3) + o,
        y,
        z,
      ]
      const trace = (label: string, m: string, p: P[], r: number[]) =>
        label === 'lid' || label === 'lowerLid'
          ? stroke(
              head,
              label,
              m,
              p.map(([y, z, o]) => patch(q * y, z, o)),
              r,
            )
          : line(
              label,
              m,
              p.map(([y, z, o]) => [q * y, z, o]),
              r,
            )
      const eye = (v: number) => 1.25 + 0.2 * (v - 6)
      function lens(label: string, m: string, v: number, width: number, height: number, depth: number) {
        sculpt(label, m, 24, 12, (a, t) => {
          const b = (t - 0.5) * 3.06,
            y = v + q * width * sin(a) * cos(b),
            z = eye(y) + height * sin(b) * (0.87 + 0.13 * cos(a))
          return head(...patch(q * y, z, 0.13 + depth * cos(a) * cos(b)))
        })
      }
      lens('sclera', chalk, 6.65, 4.16, 1.53, 0.84)
      lens('limbus', ink, 5.75, 1.64, 1.43, 1.13)
      lens('iris', iris, 5.75, 1.36, 1.29, 1.25)
      lens('pupil', ink, 5.85, 0.83, 1, 1.35)
      oval(head, 'catchlight', shine, patch(q * 5.84, 1.48, 1.4), [0.28, 0.28, 0.28], 0, 10)
      trace(
        'lid',
        ink,
        [
          [2.6, 0.45, 0.18],
          [4, 1.62, 0.61],
          [6, 2.29, 0.64],
          [8, 2.68, 0.55],
          [10, 2.65, 0.36],
          [11.6, 2.45, 0.1],
        ],
        [0.11, 0.39, 0.48, 0.49, 0.32, 0.08],
      )
      trace(
        'lowerLid',
        warm,
        [
          [2.6, 0.42, 0.17],
          [4, 0.01, 0.59],
          [6, -0.05, 0.59],
          [8, 0.42, 0.59],
          [10, 1.27, 0.43],
          [11, 2.24, 0.12],
        ],
        [0.08, 0.33, 0.37, 0.4, 0.27, 0.04],
      )
      trace(
        'orbit',
        shadow,
        [
          [4, -1.2, 0.06],
          [6.8, -1.56, 0.09],
          [9, -0.89, 0.05],
          [11, 0.42, 0.04],
        ],
        [0.04, 0.19, 0.12, 0.02],
      )
      trace(
        'brow',
        ink,
        [
          [1.45, 3.2, 0.08],
          [3, 3.42, 0.32],
          [5.8, 4.4, 0.61],
          [8.9, 5.65, 0.56],
          [10.9, 5.75, 0.3],
          [13, 4.65, 0.12],
        ],
        [0.32, 1.05, 1.14, 1.02, 0.68, 0.09],
      )
      trace(
        'furrow',
        shadow,
        [
          [1.45, 4.3, 0.05],
          [1.7, 6, 0.12],
          [2.6, 7.3, 0.05],
        ],
        [0.06, 0.17, 0.02],
      )
      trace(
        'cheek',
        warm,
        [
          [11.8, -3.9, 0.06],
          [10, -5.3, 0.04],
          [8.9, -6.1, 0.03],
        ],
        [0.02, 0.21, 0.02],
      )
      oval(head, 'ala', skin, [18.05, q * 2.83, -6.45], [2.4, left ? 1.85 : 2.35, 1.57], -0.3, 18)
      oval(head, 'nostril', ink, [19.49, q * 2.96, -7.32], [1.18, 1.04, 0.48], -0.38)
      trace(
        'fold',
        shadow,
        [
          [4.4, -7.2, 0.07],
          [5.9, -8.65, 0.05],
          [7.1, -10.9, 0.07],
        ],
        [0.05, 0.19, 0.035],
      )
      // Raised helix, bowl and antihelix.
      const ear = (x: number, y: number, z: number) => head(x, q * y, z)
      oval(head, 'ear', skin, [-4.7, q * 15, -3], [3.9, 2.55, 6.32], -0.25, 20)
      oval(head, 'concha', shadow, [-4.6, q * 17, -2.7], [2.7, 0.8, 4.48], -0.25, 16)
      stroke(
        ear,
        'helix',
        skin,
        [
          [-1.7, 16.6, -2],
          [-1.7, 17, 1],
          [-3.5, 17.1, 2.7],
          [-6.3, 17, 2.6],
          [-8, 16.7, 0.6],
          [-8, 16.9, -2],
          [-6, 17, -6.7],
          [-4.1, 16.9, -8],
          [-2.7, 16.5, -7],
        ],
        [0.4, 0.8, 0.93, 1, 0.93, 0.85, 0.75, 0.98, 0.31],
      )
      stroke(
        ear,
        'cartilage',
        warm,
        [
          [-5, 17.6, -6],
          [-5.95, 17.8, -3.3],
          [-5.25, 17.9, -0.7],
          [-3.44, 17.7, 0.3],
        ],
        [0.23, 0.74, 0.66, 0.23],
      )
      oval(head, 'tragus', skin, [-2.5, q * 17.6, -4], [1, 1, 1.58])
    }
    for (const row of [-1, 1, 0]) {
      const points: P[] = [],
        r: number[] = []
      for (let i = -8; i <= 8; i++) {
        const k = abs(i) / 8,
          y = i * 0.91,
          z = -12.5 - 1.22 * k ** 3 + 0.29 * bell((abs(i) - 2) / 1.2)
        points.push([y, z + row * (1 - k) * 0.94, 0.24 + (1 - k) * (row === 0 ? 1.35 : 0.7)])
        r.push((row === 0 ? 0.33 : row === 1 ? 1 : 1.16) * (1 - k * k) + 0.04)
      }
      line(row === 0 ? 'mouth' : 'lip', row === 0 ? ink : row === 1 ? lip : warm, points, r)
    }
    line(
      'chin',
      shadow,
      [
        [-4, -15.7, 0.02],
        [0, -15.65, 0.07],
        [4, -15.7, 0.02],
      ],
      [0.025, 0.24, 0.025],
    )
    for (const [y, z, r] of [
      [-12, 8, 0.44],
      [-10, 9.5, 0.29],
      [-8, 8, 0.39],
      [-12, -1, 0.36],
      [-11, -2, 0.27],
      [-10, -2.6, 0.23],
      [-9, -8, 0.35],
      [-10, -10, 0.24],
      [-9, -14, 0.46],
      [7, 8, 0.27],
      [11, -4, 0.41],
    ])
      oval(head, 'bead', shine, on(y, z, 0.08), [r, r, r * 1.42], 0.19, 10)

    // Cropped sides under a brushed-back crest or a close crown of twists.
    function cap(a: number, t: number, raised: number): P {
      const c = cos(a),
        u = sin(a)
      const base = 3 + 9 * c + 3 * Math.max(0, c) - 4 * bell((c - 0.31) / 0.18)
      const z = base + (21.94 - base) * t,
        { w, back } = section(z)
      const r = raised * sqrt(1 - t)
      return [c < 0 ? (-back + r) * c : plane(z, w * u) + r * c, (w + r) * u, z + raised * t]
    }
    sculpt('fade', fade, 64, 20, (a, t) => head(...cap(a, t, 0.54)))
    if (left) {
      form(
        head,
        'crest',
        hair,
        [
          [10, -2, 0, 13, 12],
          [14, -1, 0, 17, 14],
          [19, 0, 0, 18, 13],
          [23, 2, 0, 15, 11],
          [26, 7, 0, 9, 7],
          [27, 9, 0, 3, 3],
        ],
        0.85,
        36,
      )
      for (let i = -5; i <= 5; i++) {
        const y = i * 2.46,
          k = (i / 5) ** 2
        const path: P[] = [
          [14 - 6 * k, y, 14 - 4 * k],
          [17 - 5 * k, y, 20 - 4 * k],
          [14 - 5 * k, y, 25 - 5 * k],
          [6 - 4 * k, y, 26 - 5 * k],
          [-4, y, 23 - 5 * k],
          [-14, y * 0.9, 19 - 6 * k],
          [-21, y * 0.75, 14 - 6 * k],
        ]
        stroke(head, 'quiff', i % 3 ? hair : ink, path, [0.4, 2.2, 2.42, 2.4, 2.3, 1.7, 0.08], 14)
      }
      stroke(
        head,
        'fringe',
        hair,
        [
          [13, -7, 20],
          [17, -8, 18],
          [18, -8, 14],
          [17, -7, 10],
        ],
        [1.35, 1.5, 1, 0.05],
      )
    } else {
      sculpt('crop', ink, 60, 20, (a, t) => head(...cap(a, 0.29 + 0.71 * t, 2.45)))
      for (let j = 0; j < 6; j++) {
        const count = 24 - 3 * j
        for (let i = 0; i < count; i++) {
          const a = ((i + j * 0.42) * tau) / count
          const [x, y, z] = cap(a, 0.33 + 0.125 * j, 2.5)
          oval(head, 'twist', (i + j) % 4 ? hair : ink, [x, y, z], [2.87, 2.81, 3.54], -0.41, 10)
        }
      }
      for (const z of [0, 2.1])
        stroke(
          head,
          'razor',
          skin,
          [
            [6, -16, 4 + z],
            [2, -16.5, 4.8 + z],
            [-3, -16.5, 5.5 + z],
            [-9, -15.5, 5.8 + z],
          ],
          [0.05, 0.34, 0.38, 0.03],
        )
      for (const q of [-1, 1]) {
        stroke(
          head,
          'beard',
          fade,
          [
            [0.5, q * 15.9, 4],
            [0.2, q * 15.3, -6],
            [1.8, q * 14.35, -12],
            [5, q * 12.6, -16],
            [9, q * 10.6, -18.4],
            [12, q * 7, -20],
            [14, 0, -21],
          ],
          [1.35, 2.1, 2.32, 2.06, 1.99, 2.6, 2.88],
          16,
        )
        line(
          'moustache',
          fade,
          [
            [q * 0.26, -9.88, 0.48],
            [q * 3, -10.06, 0.56],
            [q * 6, -11.25, 0.48],
            [q * 8, -13.68, 0.25],
          ],
          [0.46, 0.97, 0.8, 0.06],
        )
      }
    }
  }
  return {
    name: 'Ringside',
    version: 1,
    generator: 'assembly',
    parameters: {},
    materials,
    assets,
    shapes,
    parts,
    lights: {},
    camera: { eye: [0, -500, 140], target: [0, 0, 140], span: 188 },
    exposure: 0,
  }
}
