// Last Bell | procedural portrait in centimetre authoring units
import { evaluate, sceneSchema } from '../../../src/sdk.ts'
import { traceImage } from '../../../src/tracer.ts'
import { assetPlacement } from '../../../src/assets.ts'
import { writeFileSync } from 'node:fs'
const { sin, cos, abs, max, min, sqrt, PI, exp, pow, atan2, hypot } = Math,
  tau = 2 * PI
let seed = 232
const rnd = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
const mix = (x, y, t) => x + (y - x) * t,
  clamp = (t) => min(1, max(0, t)),
  G = (a, b = 0) => exp(-a * a - b * b),
  sp = (a, p) => Math.sign(a) * abs(a) ** p
const plus = (a, b) => a.map((v, i) => v + b[i]),
  sub = (a, b) => a.map((v, i) => v - b[i]),
  mul = (a, k) => a.map((v) => v * k),
  dot = (a, b) => a.reduce((t, v, i) => t + v * b[i], 0),
  unit = (a) => mul(a, 1 / hypot(...a)),
  cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x],
  lerp = (a, b, t) => plus(a, mul(sub(b, a), t))
const Z = [0, 0, 1],
  Y = [0, 1, 0],
  X = [1, 0, 0]
function spline(A, t) {
  let i = 0
  while (i < A.length - 2 && t > A[i + 1][0]) i++
  let a = A[max(0, i - 1)],
    b = A[i],
    c = A[i + 1],
    d = A[min(i + 2, A.length - 1)],
    h = c[0] - b[0],
    u = clamp((t - b[0]) / h)
  return b.slice(1).map((v, j) => {
    j++
    return (
      mix(v, c[j], u * u * (3 - 2 * u)) +
      h * u * (1 - u) * (((1 - u) * (c[j] - a[j])) / (c[0] - a[0]) - (u * (d[j] - v)) / (d[0] - b[0]))
    )
  })
}
let parts = {},
  assets = {},
  materials = {},
  lights = {},
  prefix = 'Arena',
  batch = {}
function mat(id, color, roughness = 0.45, kind = 'matte') {
  materials[id] = { kind, color: '#' + color, roughness }
  return id
}
function mesh(m, p, I) {
  let key = prefix + '_' + m
  let b = batch[key]
  if (!b || b.positions.length + p.length > 285000) {
    key += '_' + Object.keys(parts).length
    b = batch[prefix + '_' + m] = assets[key] = { positions: [], indices: [] }
    parts[key] = { shape: 'mesh', material: m, asset: key }
  }
  let start = b.positions.length / 3
  for (let v of p) b.positions.push(Math.round(v * 100000) / 100000)
  for (let i of I) b.indices.push(i + start)
}
function grid(m, n, k, F, wrap = true) {
  let p = [],
    I = [],
    w = wrap ? n : n + 1
  for (let j = 0; j <= k; j++)
    for (let i = 0; i < w; i++) {
      p.push(...F(i / n, j / k))
      if (j < k && i < n) {
        let a = j * w + i,
          b = j * w + ((i + 1) % w)
        I.push(a, b, a + w, b, b + w, a + w)
      }
    }
  mesh(m, p, I)
}
const identity = (p) => p
function ball(m, o, r, T = identity, n = 20, k = 12) {
  grid(m, n, k, (u, v) => {
    let a = tau * u,
      b = (v - 0.5) * (PI - 0.018)
    return T(plus(o, [r[0] * cos(a) * cos(b), r[1] * sin(a) * cos(b), r[2] * sin(b)]))
  })
}
function strand(m, F, R, n = 20, k = 8) {
  let U, prev
  grid(m, k, n, (u, t) => {
    if (!u) {
      let d = unit(sub(F(min(1, t + 0.001)), F(max(0, t - 0.001))))
      U = unit(cross(d, prev ?? (abs(d[2]) < 0.92 ? Z : Y)))
      prev = cross(U, d)
    }
    let r = typeof R === 'function' ? R(t) : R
    return plus(F(t), mul(plus(mul(U, cos(u * tau)), mul(prev, sin(u * tau))), r))
  })
}
function box(m, position, dimensions, rotation = [0, 0, 0]) {
  parts['box' + Object.keys(parts).length] = {
    shape: 'box',
    material: m,
    position,
    dimensions,
    rotation,
  }
}
mat('coal', '100c10', 0.65)
mat('ink', '1e0b0b', 0.6)
mat('pupil', '070507', 0.15)
mat('white', 'c5b9ab', 0.27)
mat('spark', 'ffffff', 0.12)
mat('tape', 'f6eddb', 0.78)
mat('thread', 'c7bda8', 0.7)
mat('gold', 'efb559', 0.29, 'metal')

for (let B of [0, 1]) {
  let S = B ? -1 : 1,
    L = B ? 'Azure' : 'Crimson'
  prefix = L
  let skin = mat(L + 'Skin', B ? 'ba7151' : '80402a', B ? 0.416 : 0.392),
    lip = mat(L + 'Lip', B ? 'a35143' : '743731', 0.37),
    crease = mat(L + 'Crease', B ? '864432' : '52231b', 0.59),
    hair = mat(L + 'Hair', B ? '291813' : '151114', 0.57),
    lock = mat(L + 'Locks', B ? '42251a' : '21191a', 0.49),
    iris = mat(L + 'Iris', B ? '53766d' : '704029', 0.22)
  let hide = mat(L + 'Leather', B ? '104ab8' : 'bb1021', 0.32),
    deep = mat(L + 'Trim', B ? '081a44' : '52091a', 0.4),
    silk = mat(L + 'Satin', B ? '0a2866' : '830f24', 0.42)
  let wet = mat(L + 'Sweat', B ? 'c98560' : '994f33', 0.151)
  const yaw = B ? 0.836 : 0.885,
    tilt = B ? 0.166 : 0.171,
    H = B ? 54.97 : 54.5,
    C = B ? 25.26 : 24.8
  function head([x, y, z]) {
    let f = y * cos(tilt) + z * sin(tilt)
    return [
      S * (-C + x * cos(yaw) + f * sin(yaw)),
      x * sin(yaw) - f * cos(yaw),
      H + z * cos(tilt) - y * sin(tilt),
    ]
  }
  // jaw, chin, muzzle, temporal plane and vault
  let profile = [
    [-11.95, 0.28, 6.6, 6.1],
    [-11.6, 2.22, 8.45, 3.4],
    [-10.6, 3.65, 9.29, 0.3],
    [-9.4, 4.88, 9.36, -2.3],
    [-8.1, B ? 5.85 : 6.18, 9.06, -4],
    [-6.4, 6.42, 9.44, -5.7],
    [-4.3, 6.65, 9.38, -7.7],
    [-2.3, 7.13, 9.14, -9.1],
    [0, 7.27, 8.93, -9.85],
    [2, 7.38, 9.36, -10.05],
    [4.5, 7.55, 9.03, -9.72],
    [6.7, 7.09, 8.02, -8.9],
    [8.4, 5.95, 6.38, -7.37],
    [10, 3.74, 3.75, -4.85],
    [10.85, 0.24, -0.35, -0.86],
  ]
  const width = B ? 1.012 : 1.068
  function facial(x, z) {
    let a = abs(x),
      [w, f, b] = spline(profile, z),
      p = min(0.9999, a / w)
    let y = (f + b) / 2 + ((f - b) / 2) * sqrt(1 - p ** (2.62 - 0.6 * clamp((z - 4) / 5)))
    let g = (c, h, r, s) => G((a - c) / r, (z - h) / s)
    y += 0.59 * g(4, -2, 2.05, 1.54) - 0.34 * g(4.98, -4.6, 1.24, 1.94) + 0.34 * g(5.1, -6.52, 1.1, 1.7)
    y +=
      -1.24 * g(3.24, 0.02, 1.96, 0.96) +
      0.88 * g(2.64, 1.26 + 0.23 * (a - 2), 2.14, 0.75) +
      0.38 * g(0.44, 1.5, 0.65, 1.14) -
      0.19 * g(0.06, 2, 0.16, 0.84)
    y += 0.48 * g(0, -9.96, 2.15, 0.88) - 0.34 * g(0, -8.56, 1.74, 0.4) + 0.42 * g(0, -6.55, 2.43, 1.7)
    y +=
      0.14 * g(0.46, -5.8, 0.25, 0.7) -
      0.13 * g(0, -5.8, 0.25, 0.7) -
      0.21 * g(2.1 - 0.48 * (z + 5), -5.5, 0.24, 1.22)
    let nw = B ? 1.075 : 1.195
    y +=
      (B ? 2.01 : 1.64) * g(0, -2.25, nw, 2.36) +
      0.59 * g(0, -0.07, 0.92, 2.2) +
      (B ? 1.64 : 1.72) * g(0, -3.69, nw * 1.15, 1.01) +
      1.12 * g(nw * 1.23, -4.1, 0.75, 0.72) +
      0.67 * g(0, -4.51, 0.65, 0.69)
    y += 0.16 * g(2.15, -5.33, 1.21, 1.44) - 0.15 * g(2.86, -7.17, 0.46, 0.46)
    for (let j = 0; j < 3; j++)
      y -= 0.034 * g(1.97, 2.63 + 0.58 * j + 0.09 * cos(a * 2 + j), 2.42, 0.081)
    y += 0.012 * sin(8 * x + 3 * z) * sin(4 * z) * G((a - 4) / 2, (z + 3) / 3)
    y +=
      0.122 * g(3.4, -1.52, 1.23, 0.44) -
      0.075 * g(3.48, -1.06, 1.11, 0.185) +
      0.12 * g(1.13, 1.17, 0.39, 0.57)
    y -= 0.092 * g(0.62 + 0.17 * (z - 1.8), 1.85, 0.121, 0.62)
    y += 0.13 * g(1.23, -4.17, 0.56, 0.38) - 0.102 * g(1.89, -4.31, 0.19, 0.44)
    return y
  }
  function face(x, z, d = 0) {
    return head([x * width, facial(x, z) + d, z])
  }
  function skull(a, z, offset = 0) {
    let [w, f, b] = spline(profile, z),
      x = w * sin(a),
      c = cos(a),
      v = (f + b) / 2 + ((f - b) / 2) * c
    if (c > 0) v = mix(v, facial(x, z), clamp(c * 4))
    return head([(x + offset * sin(a)) * width, v + offset * c, z + offset * clamp(z / 9)])
  }
  grid(skin, 288, 284, (u, v) => {
    let a = u * tau,
      z = mix(-11.95, 10.85, v)
    return skull(a, z, 0.0053 * (rnd() - 0.5) + 0.003 * sin(122 * a + 6 * z) * sin(13 * z))
  })
  for (let s of [-1, 1]) {
    // eyelid aperture on convex cornea
    function aperture(t, q) {
      return 0.026 + 0.092 * t + q * max(0.0001, 1 - t * t) ** 0.752 * (q > 0 ? 0.486 : 0.334)
    }
    function globe(t, z, d = 0) {
      let x = 3.15 + 1.57 * t,
        y = 6.91 + sqrt(max(0.04, 3.33 - (t * 1.57) ** 2 - (z - 0.06) ** 2)) - 0.52 * t
      return head([s * x * width, y + d, z])
    }
    const eye = (t, q, d = 0) => globe(t, aperture(t, q), d)
    grid('white', 50, 14, (u, v) => eye((u - 0.5) * 1.999, v * 2 - 1), false)
    let gaze = s * (B ? 0.282 : 0.265)
    function disc(m, r, d) {
      grid(m, 38, 9, (u, v) => {
        let t = gaze + (cos(tau * u) * r * (0.01 + v)) / 1.57
        let z = 0.101 + sin(tau * u) * r * (0.01 + v)
        return globe(t, z, d - 1.62 * max(0, z - aperture(t, 1), aperture(t, -1) - z))
      })
    }
    disc('coal', 0.719, 0.015)
    disc(iris, 0.626, 0.032)
    disc('pupil', 0.346, 0.053)
    ball('spark', globe(gaze + 0.103 * s, 0.236, 0.104), [0.091, 0.082, 0.081], identity, 12, 7)
    for (let q of [-1, 1]) {
      grid(
        skin,
        54,
        16,
        (u, v) => {
          let t = (u - 0.5) * 1.999,
            x = 3.15 + 1.57 * t,
            z = aperture(t, q),
            edge = (1 - t * t) ** 0.5
          let A = eye(t, q, 0.061),
            E = face(s * (x + 0.41 * t), z + q * edge * (q > 0 ? 0.78 : 0.953), -0.082)
          let ridge = (q > 0 ? 0.174 : 0.173) * sin(PI * v) - 0.063 * G((v - 0.52) / 0.121)
          return plus(lerp(A, E, v), sub(head([0, ridge * edge, 0]), head([0, 0, 0])))
        },
        false,
      )
      strand(
        q > 0 ? 'ink' : crease,
        (t) => eye(1.985 * t - 0.991, q, 0.073),
        (t) => 0.011 + (q > 0 ? 0.072 : 0.037) * sin(PI * t),
        32,
      )
    }
    strand(
      crease,
      (t) => face(s * (2.57 + 2.68 * t), -0.99 - 0.19 * sin(PI * t) + 0.48 * t, 0.034),
      (t) => 0.005 + 0.016 * sin(PI * t),
    )
    // directional brow filaments
    for (let j = 0; j < 114; j++) {
      let u = rnd(),
        x = 1.02 + 4.63 * u,
        z = 0.92 + 1.02 * sin(u * 2.18) - 0.54 * u ** 5 + (rnd() - 0.5) * 0.684 * (1 - u ** 3)
      strand(
        hair,
        (t) => face(s * (x + t * 0.56), z + t * (0.41 - 0.78 * u), 0.076 + 0.048 * sin(t * PI)),
        (t) => 0.016 + 0.068 * (1 - t),
        5,
        5,
      )
    }
    // alae and ears
    let x0 = B ? 1.24 : 1.39
    grid('ink', 24, 5, (u, v) => {
      let x = x0 + 0.456 * (0.02 + v) * cos(u * tau)
      return face(s * x, -4.52 + 0.19 * (x - x0) + 0.17 * (0.02 + v) * sin(u * tau), 0.036)
    })
    let ear = ([x, y, z]) => head([s * (7.13 * width + x - 0.27 * y + 0.125 * z), y - 0.49, z - 1.65])
    ball(skin, [0, 0, 0], [0.97, 1.78, 3.29], ear)
    ball(crease, [0.73, 0.14, 0.13], [0.3, 1.18, 2.23], ear)
    strand(
      skin,
      (t) => {
        let a = -1.52 + 5.54 * t
        return ear([0.69, 1.46 * cos(a), 2.68 * sin(a)])
      },
      (t) => 0.17 + 0.21 * sin(t * PI),
      35,
    )
    strand(skin, (t) => ear([1.02, -0.8 * sin(t * 3.8), -1.37 + 3.26 * t]), 0.24)
    ball(skin, [0.97, 1, -0.37], [0.36, 0.52, 0.73], ear)
  }
  // compressed mouth
  const seam = (t) => -7.14 - 0.245 * t * t - 0.056 * cos(2 * PI * t)
  for (let q of [-1, 1])
    grid(
      lip,
      66,
      10,
      (u, v) => {
        let t = 1.998 * (u - 0.5),
          x = t * (B ? 2.78 : 3.02),
          z =
            seam(t) +
            q *
              (0.018 +
                v *
                  (1 - t * t) *
                  (q > 0 ? 0.48 + 0.19 * G((abs(t) - 0.25) / 0.17) : 0.72) *
                  (B ? 0.87 : 1.04))
        return face(
          x,
          z,
          (1 - t * t) * (0.376 * (1 - v) + 0.239 * sin(v * PI) + 0.013 * sin(81 * t) * sin(v * PI)) -
            0.048 * v,
        )
      },
      false,
    )
  strand(
    'ink',
    (u) => {
      let t = u * 2 - 1
      return face(t * (B ? 2.78 : 3.02), seam(t), 0.362 * (1 - t * t))
    },
    (t) => 0.03 + 0.059 * sin(t * PI),
    48,
  )
  // hairline recedes over temples, tapered nape
  function line(a) {
    let u = abs(atan2(sin(a), cos(a)))
    return spline(
      [
        [0, B ? 5.8 : 6.07],
        [0.45, B ? 6.52 : 6.13],
        [0.69, B ? 5.56 : 5.94],
        [0.84, 4.32],
        [1.02, 3.72],
        [1.17, 0.18],
        [1.25, -0.25],
        [1.36, 1.4],
        [1.63, 1.52],
        [1.94, -0.31],
        [2.15, -3.58],
        [PI, -5.18],
      ],
      u,
    )[0]
  }
  function scalp(a, v, d = 0) {
    let z = mix(line(a), 10.85, v)
    return skull(a, z, d + 0.14 + 0.19 * v + 0.035 * sin(44 * a + v * 5) * sin(82 * v))
  }
  grid(hair, 146, 65, (u, v) => scalp(u * tau, v))
  if (!B) {
    for (let j = 0; j < 2920; j++) {
      let a = tau * rnd(),
        v = rnd(),
        r = (0.12 + 0.261 * clamp((mix(line(a), 10.85, v) - 2) / 5)) * (0.71 + 0.57 * rnd())
      let root = scalp(a, v, 0.017 + r * 0.27)
      ball(j % 6 ? hair : lock, root, [r, r, r * 1.12], identity, 8, 5)
      if (j % 2 == 0)
        strand(
          j % 4 ? lock : hair,
          (t) =>
            plus(root, [r * 0.72 * cos(8 * t + a), r * 0.72 * sin(8 * t + a), r * (1.59 * t - 0.29)]),
          (t) => 0.038 + 0.041 * sin(PI * t),
          12,
          5,
        )
    }
  } else {
    // combed arcs swept up over short sides
    for (let j = 0; j < 815; j++) {
      let a = (rnd() - 0.5) * 2.52,
        z = line(a),
        x = sin(a) * spline(profile, z)[0],
        y = facial(x, z),
        k = rnd(),
        lift = max(0.05, 1 - (x / 7.35) ** 2)
      let path = [
        [0, x, y - 0.22, z - 0.07],
        [0.16, x + 0.54 * lift, y + 0.32 * lift, z + 2.14 * lift + 0.84],
        [0.36, x + 0.93 * lift, 5.27 * sqrt(lift), 6.21 + lift * (4.66 + k * 1.32)],
        [0.56, x + 0.59 * lift, 0.42, 5.45 + lift * (5.85 + k)],
        [0.82, x * 0.88, -6.74 * sqrt(lift), 4.11 + lift * 4.87],
        [1, x * 0.82, -9 * sqrt(lift), 3.12],
      ]
      strand(
        j % 4 ? hair : lock,
        (t) => head(spline(path, t)),
        (t) => (0.038 + 0.137 * k) * (0.42 + 0.81 * sin(t * PI)),
        25,
        6,
      )
    }
    for (let s of [-1, 1])
      for (let j = 0; j < 302; j++) {
        let a = 1.01 + rnd() * 1.76,
          h = rnd() * 0.79
        strand(
          j % 3 ? hair : lock,
          (t) => scalp(s * (a + 0.41 * t), h + 0.11 * t, 0.043),
          (t) => 0.011 + 0.048 * sin(PI * t),
          10,
          5,
        )
      }
    // bristles follow mandibular plane
    for (let j = 0; j < 15200; j++) {
      let z = -11.86 + rnd() * 10.72,
        [w] = spline(profile, z),
        a = (rnd() - 0.5) * 3.38,
        x = w * sin(a)
      let h = -9.11 + 0.79 * G(x / 1.84) + 6.18 * (abs(a) / 1.67) ** 2
      if (
        z > h + rnd() * 0.51 &&
        !(abs(x) < 2.89 && z < -5.53 - 0.28 * abs(x) && z > seam(x / 2.83) + 0.54)
      )
        continue
      let l = 0.108 + rnd() * 0.241
      strand(
        j % 3 ? hair : lock,
        (t) => skull(a + t * 0.014, z - t * l, 0.013 + 0.096 * t),
        (t) => 0.011 + 0.052 * (1 - t),
        3,
        4,
      )
    }
  }
  // beads of perspiration
  for (let j = 0; j < 168; j++) {
    let z = -5 + rnd() * 10.8,
      a = -0.19 - rnd() * 1.06
    if (abs(z) < 1.72 && a > -0.85) continue
    let r = 0.018 + 0.087 * rnd() ** 4
    ball(wet, skull(a, z, -0.34 * r), [r, r, r * (1.17 + 0.74 * rnd())], identity, 8, 5)
  }
  // mirrored stance, right-handed guard
  let world = ([x, y, z]) => [S * x, y, z],
    angle = B ? 0.85 : 0.925
  let body = ([x, y, z]) => [
    -34 + x * cos(angle) + y * sin(angle),
    4 + x * sin(angle) - y * cos(angle),
    z,
  ]
  let bones = []
  function muscle(o, r, k, A = X, D = Y, E = Z) {
    bones.push({ o, r, k, A, D, E })
  }
  function along(a, b, r, w, k, extra = 0, ref = Y) {
    let E = unit(sub(b, a)),
      A = unit(cross(ref, E)),
      D = cross(E, A)
    muscle(lerp(a, b, 0.5), [r, w, hypot(...sub(a, b)) / 2 + extra], k, A, D, E)
  }
  let lateral = [cos(angle), sin(angle), 0],
    front = [sin(angle), -cos(angle), 0]
  function torso(o, r, k) {
    muscle(body(o), r, k, lateral, front)
  }
  torso([0, -3, 6], [14.72, 10.91, 28], 2)
  torso([0, -1.8, 25], [18.3, 12.16, 16.6], 3.1)
  torso([0, -2, 35], [19.17, 10.62, 8.66], 2.35)
  along(body([0, 0, 33]), [-C - 1.61, 1, 53], 8.32, 8.02, 3.05, 3.75)
  along([-33.56, 2.71, 37.77], [-29.45, 1.73, 51.99], 7.63, 7.49, 2.77, 2.14)
  for (let s of [-1, 1]) {
    along(body([s * 18, -0.8, 37.1]), body([s * 4, 0.24, 44.61]), 4.61, 7.12, 2.62, 2, lateral)
    along(body([s * 1.8, 8.16, 38.27]), body([s * 5.19, 6.52, 49.31]), 2.68, 2.47, 2.82, 0.93)
    torso([s * 9.05, 8.19, 32.26], [8.72, 5.1, 7.22], 1.29)
    torso([s * 8, 8.81, 30.26], [7.4, 4.28, 4.88], 1)
    along(body([s * 1.35, 10, 38.04]), body([s * 15.26, 6.86, 40.2]), 1.32, 1.55, 1.53, 1.1)
    torso([s * 14.38, -0.84, 26], [5.57, 8.3, 12.28], 2.32)
    torso([s * 11.2, 1.26, 12.8], [4.46, 7.65, 14], 2.05)
    for (let j = 0; j < 4; j++)
      torso([s * (4.02 + j * 0.11), 8.46 - j * 0.54, 21.16 - j * 5.77], [4.04, 3.07, 3.72], 1.2)
    for (let j = 0; j < 3; j++)
      along(
        body([s * 8.5, 8.5 - j * 0.5, 19 - j * 3.41]),
        body([s * 14.51, 4.93 - j * 0.48, 24.43 - j * 3.4]),
        1.4,
        1.66,
        1.26,
        1.5,
      )
  }
  let hands = []
  for (let near of [true, false]) {
    let s = near ? -1 : 1
    let sh = body([19.27 * s, 0.78, 36.06 + (near && B ? 0.52 : 0)]),
      el = near ? [-38.27, -22.26, B ? 9.07 : 8.25] : [-13.08, 14.3, 10.42]
    let wrist = near
      ? [-21.18, -20.93, B ? 24.88 : 23.92]
      : [B ? -11.21 : -11.46, 7.13, B ? 30.84 : 28.77]
    hands.push({ near, el, wrist })
    let arm = (t) => lerp(sh, el, t)
    muscle(sh, [8.12, 7.47, 7.98], 1.73)
    along(
      plus(arm(-0.058), [-2.91, -2.44, 0]),
      plus(arm(0.413), [-2.44, -3.28, 0]),
      4.94,
      4.87,
      1.44,
      2.69,
    )
    along(plus(arm(-0.06), mul(front, 3.55)), plus(arm(0.321), mul(front, 3.81)), 4.89, 4.67, 1.08, 1.96)
    along(arm(-0.04), arm(0.37), 6.83, 7.07, 1.08, 1.75)
    along(arm(0.21), el, 5.31, 5.02, 1.77, 2.37)
    let bicep = unit(plus(front, [0.03, near ? -0.33 : 0, 0]))
    along(plus(arm(0.318), mul(bicep, 3.91)), plus(arm(0.881), mul(bicep, 3.64)), 4.47, 4.64, 1.01, 1.22)
    along(
      plus(arm(0.421), [-0.54, -3.41, 0]),
      plus(arm(0.894), [-0.68, -2.74, 0]),
      3.08,
      3.27,
      1.17,
      1.43,
    )
    along(plus(arm(0.23), [-3.33, -0.5, 0]), plus(arm(0.82), [-2.33, -0.32, 0]), 4.5, 5.27, 1.08, 1.17)
    muscle(el, [4.87, 4.69, 4.59], 1.6)
    let fore = (t) => lerp(el, wrist, t)
    along(el, fore(0.72), 5.36, 5.26, 1.06, 2.5)
    along(fore(0.17), fore(1.12), 4.11, 4.02, 1.46, 2.05)
    along(
      plus(fore(0.12), [1.64, -3.41, 0]),
      plus(fore(0.626), [0.72, -2.21, 0]),
      2.63,
      2.21,
      0.84,
      1.25,
    )
  }
  // smooth implicit union of oriented muscle volumes, sampled into surface nets
  function sculpt() {
    let h = 0.391,
      nx = 162,
      ny = 154,
      nz = 195,
      plane = nx * ny,
      N = plane * nz,
      start = [-60, -31, -14]
    let field = new Float32Array(N).fill(100),
      ids = new Int32Array(N).fill(-1)
    for (let { o, r, k, A, D, E } of bones) {
      let c = mul(sub(o, start), 1 / h),
        scale = min(...r)
      let range = o.map(
        (_, i) => (hypot(A[i] * r[0], D[i] * r[1], E[i] * r[2]) * (1 + (k + 1) / scale)) / h + 1,
      )
      let lo = c.map((x, i) => max(0, Math.floor(x - range[i]))),
        hi = c.map((x, i) => min([nx, ny, nz][i], Math.ceil(x + range[i])))
      for (let z = lo[2]; z < hi[2]; z++)
        for (let y = lo[1]; y < hi[1]; y++)
          for (let x = lo[0]; x < hi[0]; x++) {
            let u = (x - c[0]) * h,
              v = (y - c[1]) * h,
              w = (z - c[2]) * h,
              i = x + y * nx + z * plane
            let a = (u * A[0] + v * A[1] + w * A[2]) / r[0],
              b = (u * D[0] + v * D[1] + w * D[2]) / r[1],
              e = (u * E[0] + v * E[1] + w * E[2]) / r[2]
            let d = (sqrt(a * a + b * b + e * e) - 1) * scale,
              f = field[i]
            field[i] = min(d, f) - 0.25 * k * max(0, 1 - abs(d - f) / k) ** 2
          }
    }
    let P = [],
      I = [],
      stride = [1, nx, plane],
      off = [0, 1, nx, 1 + nx, plane, plane + 1, plane + nx, plane + 1 + nx]
    for (let z = 0; z < nz - 1; z++)
      for (let y = 0; y < ny - 1; y++)
        for (let x = 0; x < nx - 1; x++) {
          let i = x + y * nx + z * plane,
            mask = 0
          for (let j = 0; j < 8; j++) if (field[i + off[j]] < 0) mask |= 1 << j
          if (!mask || mask == 255) continue
          let Q = [0, 0, 0],
            count = 0
          for (let j = 0; j < 8; j++)
            for (let d = 0; d < 3; d++) {
              if (j & (1 << d)) continue
              let a = field[i + off[j]],
                b = field[i + off[j] + stride[d]]
              if (a < 0 == b < 0) continue
              count++
              for (let l = 0; l < 3; l++) Q[l] += d == l ? a / (a - b) : (j >> l) & 1
            }
          let a = (ids[i] = P.length / 3)
          P.push(...world(plus(start, mul(plus([x, y, z], mul(Q, 1 / count)), h))))
          for (let d = 0; d < 3; d++) {
            if (field[i] < 0 == field[i + stride[d]] < 0) continue
            let u = stride[(d + 1) % 3],
              v = stride[(d + 2) % 3],
              b = ids[i - u],
              c = ids[i - u - v],
              e = ids[i - v]
            if (!(min(b, c, e) >= 0) || !x || !y || !z) continue
            if (field[i] < 0) I.push(a, b, c, a, c, e)
            else I.push(a, e, c, a, c, b)
          }
        }
    for (let l = 0; l < 4; l++) {
      let acc = new Float64Array(P.length),
        cnt = new Float64Array(P.length / 3)
      for (let j = 0; j < I.length; j++) {
        let a = I[j],
          b = I[j % 3 == 2 ? j - 2 : j + 1]
        cnt[a]++
        for (let k = 0; k < 3; k++) acc[a * 3 + k] += P[b * 3 + k]
      }
      P = P.map((x, i) => mix(x, acc[i] / (cnt[Math.floor(i / 3)] || 1), 0.51))
    }
    // Surface detail across the exposed arms and upper chest.
    const branch = [
      [9, -37.2],
      [13, -36.21],
      [15, -35.93],
      [17, -36.69],
      [19, -37.07],
      [24, -39.12],
      [29, -39.62],
      [31, -40.18],
      [35, -40.34],
      [38, -39.3],
    ]
    let prior = seed
    for (let i = 0; i < P.length; i += 3) {
      let x = S * P[i],
        y = P[i + 1],
        z = P[i + 2]
      if (z < 5 || y > -3) continue
      let v = spline(branch, z)[0] + 0.134 * sin(z * 1.16 + B) + 0.084 * sin(z * 0.73)
      let veins =
        0.085 * G((v - x) / 0.336, (z - 24) / 10.04) +
        0.073 * G((v - x + (z - 19) * 0.39) / 0.32, (z - 17) / 4.2)
      veins +=
        0.082 * G((x + 33.37 - (z - 14) * 0.765 - 0.162 * cos(z * 1.42)) / 0.36, (z - 14.3) / 4.26)
      P[i + 1] -= veins * clamp((-y - 13) * 0.23) + 0.009 * (rnd() - 0.5)
      if (z > 14 && z < 45 && y < -11 && rnd() < 0.013) {
        let r = 0.029 + 0.084 * rnd() ** 3
        ball(wet, [P[i], P[i + 1] + 0.29 * r, z], [r, r, r * (1.12 + 0.44 * rnd())], identity, 8, 5)
      }
    }
    seed = prior
    mesh(skin, P, I)
  }
  sculpt()
  // satin waistband with metallic welts
  for (let [m, z, h, r] of [
    [silk, -9, 12, 0],
    [deep, 2, 4, 0],
    ['gold', 2.24, 0.4, 0.16],
    ['gold', 5.36, 0.26, 0.16],
  ])
    grid(m, 112, 14, (u, v) => {
      let a = tau * u,
        d = r + 0.112 * sin(63 * a) + 0.069 * cos(7 * v * PI)
      return world(body([(17.02 + d) * sin(a), (14.23 + d) * cos(a) - 3, z + h * v]))
    })
  for (let { near, el, wrist } of hands) {
    let axis = unit(sub(wrist, el)),
      A = unit(cross(Y, axis)),
      D = cross(axis, A)
    function glove([x, y, z]) {
      let rot = near ? -0.71 : 0.19
      ;[x, y] = [x * cos(rot) - y * sin(rot), y * cos(rot) + x * sin(rot)]
      let bend = near ? -0.395 : 0.012
      let dx = bend * max(0, z)
      z += abs(bend) * max(0, z) * 0.25
      return world(plus(wrist, plus(mul(axis, z), plus(mul(A, x + dx), mul(D, y)))))
    }
    function band(m, z, h, w, d, dr, style = 0) {
      grid(m, 86, 14, (u, v) => {
        let a = u * tau,
          b = 0.194 * sin(PI * v) ** 0.34 + v * dr + (style ? 0.043 * sin(PI * v * 7 + a * 2) : 0)
        return glove([
          (w + b) * sp(sin(a), 0.87),
          (d + b) * sp(cos(a), 0.87),
          z + h * v + (style ? 0.35 * sin(a + style) : 0),
        ])
      })
    }
    band('tape', -9.2, 7.08, 5.69, 5.71, -1.01, 1)
    grid('thread', 86, 5, (u, v) =>
      glove([
        (4 + 1.74 * v) * sp(sin(tau * u), 0.87),
        (4 + 1.75 * v) * sp(cos(tau * u), 0.87),
        -9.15 + 0.35 * sin(tau * u + 1),
      ]),
    )
    for (let j = 0; j < 5; j++)
      band(
        j % 2 ? 'thread' : 'tape',
        -9 + j * 1.29,
        1.46,
        5.8 - 0.18 * j,
        5.84 - 0.18 * j,
        -0.134,
        1 + j * 0.32,
      )
    band(deep, -4.78, 7.92, 5.07, 5.38, 0.65)
    band(hide, -4.16, 6.46, 5.28, 5.63, 0.53)
    for (let z of [-4.71, 2.16]) band('gold', z, 0.41, 5.35 + (z + 4) * 0.073, 5.69 + (z + 4) * 0.073, 0)
    for (let j = 0; j < 2; j++)
      for (let k = 0; k < 37; k++) {
        let z = j ? 1.59 : -3.55
        strand(
          'thread',
          (t) => {
            let a = (tau * (k + 0.69 * t)) / 37
            return glove([(5.59 + j * 0.43) * sp(sin(a), 0.87), (5.95 + j * 0.43) * sp(cos(a), 0.87), z])
          },
          0.045,
          3,
          5,
        )
      }
    // double-bound inset leather wrist straps
    function strap(a, z, b = 0) {
      let r = 0.224 + (0.53 * (z + 4.16)) / 6.46 + b
      return glove([(5.28 + r) * sp(sin(a), 0.87), (5.63 + r) * sp(cos(a), 0.87), z])
    }
    for (let s of [-1, 1]) {
      grid(
        deep,
        52,
        6,
        (u, v) => strap(1 + 4.21 * u, -0.83 + s * (0.46 + 1.04 * v + 1.02 * abs(2 * u - 1)), 0.051),
        false,
      )
      strand(
        'gold',
        (u) => strap(1 + 4.21 * u, -0.83 + s * (1.45 + 1.02 * abs(2 * u - 1)), 0.106),
        0.079,
        54,
      )
      for (let j = 0; j < 32; j++)
        strand(
          'thread',
          (t) => {
            let u = (j + t * 0.57) / 32
            return strap(1 + 4.21 * u, -0.83 + s * (0.74 + 1.02 * abs(2 * u - 1)), 0.104)
          },
          0.04,
          4,
          5,
        )
    }
    // bent, padded fist; separate palm roll, piping and thumb
    let shape = [
      [1, 4.86, 4.57, 0, 0],
      [3, 5.85, 5.71, 0.09, 0],
      [5, 6.34, 6.51, 0.35, 0.06],
      [7.9, 6.64, 7.29, 0.45, 0.42],
      [10.81, 6.85, 7.92, 0.11, 0.86],
      [13.5, 6.51, 7.52, -0.26, 1.13],
      [15.3, 5.31, 6.34, -0.41, 1.22],
      [16.51, 3.14, 4.18, -0.57, 1],
      [17.04, 0.16, 0.24, -0.73, 1],
    ]
    function pad(a, z, b = 0) {
      let [w, d, x, y] = spline(shape, z),
        q = 0.758
      let ripple =
        0.133 * sin(a * 13 + z * 1.5) * G((z - 4) / 2) +
        0.078 * cos(a * 21 - z) * G((z - 5) / 2) +
        0.013 * sin(a * 43 + z * 8) * sin(8 * z - a * 11)
      for (let j = 0; j < 4; j++)
        ripple -=
          0.094 * G((z - 4.2 - j * 0.94 - 0.7 * sin(3 * a + j * 0.5)) / 0.19) * G((a - 2.86) / 1.03)
      ripple -= 0.18 * G((z - 9.22 - 0.82 * cos(3 * a)) / 0.27) * G((a - 1.55) / 0.47)
      return glove([x + (w + ripple + b) * sp(sin(a), q), y + (d + ripple + b) * sp(cos(a), q), z])
    }
    grid(hide, 196, 147, (u, v) => pad(tau * u, mix(1, 17.04, v), 0.0102 * (rnd() - 0.5)))
    for (let s of [-1, 1]) {
      strand(deep, (t) => pad(s * (1.69 + 0.58 * cos(t * PI)), 2.63 + t * 13.94, 0.024), 0.113, 49)
      strand(hide, (t) => pad(s * (1.73 + 0.58 * cos(t * PI)), 2.63 + t * 13.94, 0.054), 0.077, 49)
    }
    ball(deep, [2, 5.26, 7.12], [4.35, 3.08, 4.69], glove, 38, 22)
    let thumb = [
      [1, 1, 1, 3.69, 1.84],
      [3, 2.12, 2.63, 4.6, 2.22],
      [5.7, 2.85, 3.05, 5.75, 2.45],
      [8.63, 2.88, 3, 6.18, 2.94],
      [10.53, 2.36, 2.34, 5.66, 3.21],
      [11.88, 0.15, 0.21, 4.8, 3.33],
    ]
    function finger(a, z, d = 0) {
      let [w, h, x, y] = spline(thumb, z)
      return glove([x + (w + d) * sin(a), y + (h + d) * cos(a), z])
    }
    grid(hide, 48, 43, (u, v) => finger(u * tau, 1 + v * 10.88))
    strand(deep, (t) => finger(1.92 + 0.32 * t, 1.6 + 10.08 * t), 0.109, 32)
    strand('gold', (t) => finger(1.99 + 0.32 * t, 1.6 + 10.08 * t, 0.025), 0.042, 32)
  }
}
prefix = 'Arena'
mat('night', '101925', 0.98)
mat('steel', '314057', 0.42, 'metal')
mat('rope', 'e3e2d7', 0.59)
mat('signal', '1877d5', 0.46)
mat('amber', 'ff804d', 0.34)
mat('sky', '9adcff', 0.3)
box('night', [0, 214, 32], [310, 3, 230])
box('night', [0, 0, -33], [350, 340, 4])
for (let j = 0; j < 3; j++) {
  let z = 8 + j * 15.43
  let rope = (t) => [mix(-90, 90, t), 62, z + 3.2 * (t - 0.5) + 0.81 * (2 * t - 1) ** 2]
  strand(['AzureLeather', 'rope', 'CrimsonLeather'][j], rope, 1.21, 48, 24)
  for (let s of [-1, 1]) {
    let a = [s * 58, 63, z + s * 1.32],
      b = [s * 68, -32, z + s * 1.3 - 3]
    strand(['AzureLeather', 'rope', 'CrimsonLeather'][j], (t) => lerp(a, b, t), 1.21, 12, 20)
  }
}
for (let s of [-1, 1]) {
  let padColor = s == 1 ? 'AzureLeather' : 'CrimsonLeather',
    binding = s == 1 ? 'AzureTrim' : 'CrimsonTrim'
  function corner(u, v, b = 0) {
    let r = 4.76 - 0.21 * cos(v * 6 * PI) - 0.56 * Math.pow(abs(2 * v - 1), 16) + b
    return [s * (57.48 + r * sp(cos(tau * u), 0.73)), 59 + r * sp(sin(tau * u), 0.73), 2.51 + 42.64 * v]
  }
  grid(padColor, 62, 64, (u, v) => corner(u, v))
  for (let v of [0.025, 0.307, 0.655, 0.974]) {
    grid(binding, 62, 7, (u, t) => corner(u, v + 0.021 * t, 0.08 + 0.14 * sin(t * PI)))
    strand(padColor, (t) => corner(t, v + 0.021, 0.112), 0.068, 60)
  }
  ball(padColor, [s * 57.48, 59, 45.16], [4, 4, 0.67])
}
// Elliptical reflectors, each with concentric diffusing glass rings
let frost = [
  'ffffff',
  'def6ff',
  'a7cff5',
  '80b4db',
  '6691b4',
  '456b90',
  '324e70',
  '243953',
  '1b2a40',
  '142034',
  '101a2a',
  '0d1522',
  '0b111c',
  '090d16',
  '070b12',
  '06090f',
  '05070c',
  '040609',
  '030507',
  '030406',
  '020305',
].map((c, i) => mat('frost' + i, c, 1))
function beacon(x, y, z, r, levels = 21, tint = frost[0]) {
  for (let j = levels - 1; j >= 0; j--) {
    let d = r * (1 + j * 0.103 + 0.0062 * j * j)
    let m = j == 0 ? tint : frost[j]
    grid(m, 39, 1, (u, v) => [
      x + d * cos(tau * u) * (0.03 + v),
      y + j * 0.044 - 0.005 * v,
      z + d * sin(tau * u) * (0.03 + v),
    ])
  }
}
for (let side of [-1, 1]) {
  for (let k = 0; k < 6; k++) {
    let x = side * (39.7 + k * 3.36),
      z = 61.91 - 0.54 * k
    for (let j of [-1, 1]) beacon(x, 122, z + j * 1.51, 0.945 + 0.085 * rnd())
  }
  for (let k = 0; k < 4; k++) {
    let x = side * (7.13 + k * 2.51),
      z = 64.72 + 0.29 * k
    beacon(x, 122, z, 0.842 + 0.065 * rnd())
  }
}
mat('rafters', '090e18', 0.99)
for (let j = 0; j < 4; j++) {
  let F = (t) => [136 * t - 68, 142, 16 + j * 10.5 + 5.5 * (2 * t - 1) ** 2]
  strand('rafters', F, 0.73, 64, 12)
  strand('night', (t) => plus(F(t), [0, 0, 0.98]), 0.146, 64, 8)
  for (let k = 0; k < 110; k++) {
    let [x, y, z] = F(rnd()),
      d = 0.14 + 0.67 * rnd() ** 4
    let m = [
      'amber',
      'signal',
      'sky',
      'steel',
      'CrimsonTrim',
      'steel',
      'rafters',
      'steel',
      'steel',
      'night',
      'steel',
    ][k % 11]
    ball(m, [x, y - rnd() * 8, z + 1.64 + 7.36 * rnd()], [d, d * 0.38, d], identity, 11, 6)
  }
}
for (let j = 0; j < 380; j++) {
  let x = rnd() * 132 - 66,
    z = 4 + rnd() * 47 + 0.0019 * x * x,
    r = 0.049 + 0.43 * rnd() ** 3
  ball(
    [
      'steel',
      'steel',
      'night',
      'signal',
      'steel',
      'ink',
      'night',
      'night',
      'night',
      'night',
      'amber',
      'sky',
    ][j % 12],
    [x, 129 + rnd() * 6, z],
    [r, 0.35 * r, r],
    identity,
    9,
    5,
  )
}
function panel(position, size, height, power, color, target = [0, 0, 35]) {
  lights['panel' + Object.keys(lights).length] = {
    position,
    size,
    height,
    power,
    color: '#' + color,
    target,
  }
}
panel([0, -36, 87], 33, 18, 49600, 'ffead6', [0, 0, 47])
panel([0, -79, 34], 65, 39, 15600, 'abc4ff')
panel([0, -29, 44], 14, 7, 2760, 'ffd2ad', [0, 1, 52])
panel([-53, 19, 65], 11, 42, 59000, 'ff5c36', [-30, 0, 44])
panel([54, 21, 62], 12, 43, 63800, '50baff', [27, 0, 44])
panel([0, 29, 80], 42, 10, 77600, 'd7eeff', [0, 0, 48])
panel([0, 108, 64], 112, 18, 215000, 'b1d3ff', [0, 126, 61])

for (let [key, a] of Object.entries(assets)) {
  let { position, dimensions } = assetPlacement(a.positions)
  Object.assign(parts[key], { position, dimensions: dimensions.map((x) => max(0.001, x)) })
}
let triangles = Object.values(assets).reduce((n, a) => n + a.indices.length / 3, 0)
console.log({ triangles, parts: Object.keys(parts).length })
const scene = sceneSchema.parse({
  version: 1,
  name: 'Last Bell',
  generator: 'assembly',
  parameters: {},
  camera: { eye: [0, -219, 40], target: [0, 0, 34.32], span: 70.6 },
  environment: { strength: 0.095 },
  materials,
  parts,
  assets,
  lights,
  exposure: 0,
})
const frame = evaluate(scene)
if (process.argv[2] === 'check') {
  console.log('Scene size', JSON.stringify(scene).length)
  process.exit(0)
}
writeFileSync('scene.json', JSON.stringify(scene))
const shot = await traceImage(frame, {
  width: 1280,
  height: 800,
  samples: 256,
  backend: 'auto',
  sampler: 'progressive',
  toneMapping: 'filmic',
  denoise: true,
})
writeFileSync('hero.png', shot.png)
console.log(shot.backend, shot.elapsedMs)
