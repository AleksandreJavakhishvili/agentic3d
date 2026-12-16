// From studio: AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/encore/agentic3d-edit/generate.ts
import { evaluate, glb } from '../../../src/sdk.ts'
import * as T from 'three'
import { writeFileSync } from 'node:fs'
import { validateBytes } from 'gltf-validator'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
const save = (name, data) => writeFileSync(new URL(name, import.meta.url), data)
const materials = {},
  parts = {},
  assets = {},
  tracks = []
const scene = {
  version: 1,
  name: 'Figaro • Nocturne in Two • Second Edition',
  generator: 'assembly',
  parameters: {},
  materials,
  parts,
  assets,
  animation: { duration: 2, loop: true, tracks },
  camera: { eye: [140, -430, 165], target: [5, -5, 100], span: 244 },
  lights: {},
  exposure: 0,
}
for (const [name, color, roughness] of [
  ['burgundy', '72132d', 0.23],
  ['garnet', '992545', 0.26],
  ['ink', '210f1a', 0.21],
  ['brass', 'efae48', 0.28],
  ['gold', 'ffda84', 0.22],
  ['bronze', '99501e', 0.34],
  ['cream', 'fff0cc', 0.32],
  ['snow', 'fffdf4', 0.19],
  ['ruby', 'bd1839', 0.27],
  ['cherry', 'ec3845', 0.24],
  ['peach', 'ee875b', 0.38],
  ['amber', 'ef8927', 0.23],
])
  materials[name] = {
    kind: ['brass', 'gold', 'bronze'].includes(name) ? 'metal' : 'matte',
    color: '#' + color,
    roughness,
  }
const zero = [0, 0, 0],
  front = [90, 0, 0],
  side = [0, 90, 0]
function part(parent, name, material, position, dimensions, rotation = zero, asset?) {
  parts[name] = {
    parent,
    material,
    position,
    dimensions,
    rotation,
    ...(asset ? { shape: 'mesh', asset } : { shape: 'sphere' }),
  }
  return name
}
function mesh(id, g) {
  const idx = []
  const v = (i) => new T.Vector3().fromBufferAttribute(g.attributes.position, i)
  for (let i = 0; i < g.index.count; i += 3) {
    const tri = Array.from(g.index.array.slice(i, i + 3))
    if (new T.Triangle(...tri.map(v)).getArea() > 1e-10) idx.push(...tri)
  }
  assets[id] = {
    positions: Array.from(g.attributes.position.array),
    normals: Array.from(g.attributes.normal.array),
    indices: idx,
  }
  return id
}
function turn(id, profile) {
  return mesh(
    id,
    new T.LatheGeometry(
      profile.map(([r, h]) => new T.Vector2(r, h)),
      64,
    ).rotateX(Math.PI / 2),
  )
}
const disk = turn('medal', [
  [0, 0],
  [0.91, 0],
  [0.97, 0.06],
  [1, 0.2],
  [1, 0.8],
  [0.97, 0.94],
  [0.91, 1],
  [0, 1],
])
const drum = turn('barrel', [
  [0, 0],
  [0.78, 0],
  [0.9, 0.02],
  [0.98, 0.07],
  [1, 0.14],
  [1, 0.86],
  [0.98, 0.93],
  [0.9, 0.98],
  [0.78, 1],
  [0, 1],
])
const rim = mesh('fillet', new T.TorusGeometry(1, 0.078, 12, 64))
const loop = mesh('loop', new T.TorusGeometry(1, 0.255, 20, 64))
const arc = (p, n, m, points, r) => {
  const g = new T.TubeGeometry(
    new T.CatmullRomCurve3(points.map((a) => new T.Vector3(...a))),
    32,
    r,
    10,
    false,
  )
  g.computeBoundingBox()
  part(
    p,
    n,
    m,
    g.boundingBox.getCenter(new T.Vector3()).toArray(),
    g.boundingBox.getSize(new T.Vector3()).toArray(),
    zero,
    mesh(n, g),
  )
}
const body = turn('dressCoat', [
  [0, -27],
  [21, -27],
  [27, -26],
  [30, -23],
  [31, -19],
  [30, -13],
  [27, -3],
  [26, 6],
  [27, 15],
  [25, 19],
  [20, 23],
  [12, 25],
  [0, 25],
])
part(null, 'coat', 'burgundy', [0, 0, 70], [62, 50, 52], zero, body)
part(null, 'hem', 'brass', [0, 0, 50], [62.8, 50.8, 2.3], zero, rim)
part(null, 'hemThread', 'gold', [0, 0, 53], [62, 50, 1], zero, rim)
part(null, 'collar', 'brass', [0, 0, 96], [35, 32, 10], zero, drum)
part(null, 'bib', 'cream', [0, -19, 82], [28, 12, 29])
for (let i = 0; i < 3; i++) part(null, 'stud' + i, 'ink', [0, -25, 84 - i * 5], [2.6, 2, 2.6])
part(null, 'knot', 'cherry', [0, -30, 91], [11, 10, 12])
const shoe = turn('oxford', [
  [0, 0],
  [0.86, 0],
  [0.95, 0.04],
  [1, 0.17],
  [0.99, 0.37],
  [0.94, 0.55],
  [0.8, 0.73],
  [0.6, 0.88],
  [0.38, 0.96],
  [0, 1],
])
for (const s of [-1, 1]) {
  const a = s > 0 ? 'L' : 'R',
    x = s * 16
  const foot = part(null, 'shoe_' + a, 'ink', [x, -4, 9], [29, 41, 18], [0, 0, s * 11], shoe)
  part(foot, 'welt' + a, 'brass', [0, 0, -5.6], [29.4, 41.6, 1.35], zero, rim)
  part(foot, 'spat' + a, 'burgundy', [0, 4, 7], [21, 22, 18], zero, drum)
  part(foot, 'buckle' + a, 'gold', [0, -7.2, 10], [10, 6, 3], front, drum)
  part(null, 'shin' + a, 'brass', [x, 0, 29], [13, 13, 23], zero, drum)
  for (let j = 0; j < 3; j++)
    part(null, 'rib' + a + j, 'bronze', [x, 0, 25 + j * 3], [14, 14, 1.4], zero, rim)
  part(null, 'trouser' + a, 'garnet', [x, 0, 42], [21, 22, 21], zero, drum)
  part(null, 'stripe' + a, 'gold', [x, 0, 34], [21, 22, 2], zero, rim)
  part(null, 'tails' + a, 'burgundy', [s * 13, 18, 49], [24, 10, 46], [-19, -s * 13, 0])
  part(null, 'revers' + a, 'garnet', [s * 13, -18, 81], [10, 10, 31], [0, s * 26, 0])
  arc(
    null,
    'braid' + a,
    'gold',
    [
      [s * 18, -21, 89],
      [s * 13, -23.7, 80],
      [s * 5, -23, 67],
    ],
    0.85,
  )
  for (let j = 0; j < 3; j++) {
    const y = -20.5 - j * 1.2
    part(null, 'button' + a + j, 'brass', [s * 11, y, 69 - j * 6], [4.4, 3.8, 4.4])
  }
  part(null, 'bow' + a, 'ruby', [s * 9, -27, 91], [16, 10, 15], [0, -s * 16, 0])
  part(null, 'fold' + a, 'cherry', [s * 8, -31, 92], [8, 2.5, 4], [0, -s * 20, 0])
}
// The mask is built around a single nodding shell.
const h = part(null, 'Figaro', 'burgundy', [0, 0, 129], [87, 69, 70])
for (const s of [-1, 1]) {
  const a = s > 0 ? 'L' : 'R'
  part(
    h,
    'tuft' + a,
    'burgundy',
    [s * 32, 0, 20],
    [16, 20, 33],
    [0, s * 31, 0],
    turn('plume' + a, [
      [0, 0],
      [0.8, 0.13],
      [1, 0.32],
      [0.94, 0.5],
      [0.7, 0.7],
      [0.13, 0.98],
      [0, 1],
    ]),
  )
  part(h, 'hinge' + a, 'brass', [s * 41, 0, 0], [26, 26, 7], side, drum)
  part(h, 'dial' + a, 'garnet', [s * 44, 0, 0], [20, 20, 4], side, disk)
  part(h, 'pin' + a, 'gold', [s * 46, 0, 0], [10, 10, 3], side, disk)
  part(h, 'slot' + a, 'bronze', [s * 47.55, 0, 0], [1, 1.4, 7], [35, 0, 0])
  const face = part(h, 'mask' + a, 'cream', [s * 18.4, -26, 0], [40, 20, 45], [0, 0, s * 21])
  part(face, 'spectacle' + a, 'brass', [0, -6, 2], [36.8, 36.8, 3.2], front, rim)
  part(face, 'liner' + a, 'bronze', [0, -7.6, 2], [29, 6, 30])
  part(face, 'iris' + a, 'amber', [0, -9.1, 2], [27, 6, 28])
  part(face, 'eye' + a, 'ink', [-s * 1, -11, 2.8], [22, 7, 24])
  part(face, 'spark' + a, 'snow', [-s * 1 - 3.6, -14.2, 7], [6, 1.6, 6])
  part(face, 'gleam' + a, 'snow', [-s * 1 + 3, -14.3, 1], [2.6, 1, 2.6])
  part(face, 'blush' + a, 'peach', [s * 5, -7.4, -14], [9, 3.4, 4])
  part(face, 'brow' + a, 'garnet', [s * 1, -6, 19.6 + s * 1.2], [28, 8, 7], [0, -s * 5 + 5, 0])
  part(face, 'browEdge' + a, 'gold', [s * 1, -9, 20.8 + s * 1.2], [24, 2, 2.2], [0, -s * 5 + 5, 0])
}
part(h, 'chin', 'cream', [0, -23, -13], [41, 16, 28])
part(h, 'lowerBeak', 'amber', [0, -34, -13], [10, 10, 10])
part(h, 'smile', 'bronze', [0, -37, -10], [13, 10, 6])
part(
  h,
  'beak',
  'brass',
  [0, -38, -7],
  [16, 17, 14],
  [-29, 0, 0],
  turn('bill', [
    [0, 0],
    [0.18, 0.07],
    [0.85, 0.44],
    [1, 0.6],
    [0.92, 0.78],
    [0.64, 0.93],
    [0, 1],
  ]),
)
const hat = part(h, 'brim', 'ink', [-6, 1, 31], [59, 52, 5], [-4, -10, 0], drum)
part(hat, 'cord', 'gold', [0, 0, 0], [60, 53, 1.45], zero, rim)
part(
  hat,
  'topper',
  'burgundy',
  [0, 0, 11],
  [42, 40, 21],
  zero,
  turn('silk', [
    [0, 0],
    [0.89, 0],
    [0.86, 0.3],
    [0.88, 0.55],
    [1, 0.91],
    [1, 0.96],
    [0.96, 1],
    [0, 1],
  ]),
)
part(hat, 'ribbon', 'ruby', [0, 0, 6], [38, 36, 7], zero, drum)
// A raised, faceted five-point badge over a dark enamel backing.
function badge(id, rise) {
  const ring = Array.from({ length: 10 }, (_, i) => {
    const angle = i * Math.PI / 5
    const radius = i % 2 ? 0.445 : 1
    return [-radius * Math.sin(angle), radius * Math.cos(angle), 0]
  })
  const vertices = []
  for (let i = 0; i < 10; i++) {
    const a = ring[i], b = ring[(i + 1) % 10]
    const c = [a[0], a[1], -0.16], d = [b[0], b[1], -0.16]
    vertices.push(0, 0, rise, ...a, ...b, ...a, ...c, ...d, ...a, ...d, ...b,
      0, 0, -0.16, ...d, ...c)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  g.setIndex(vertices.map((_, i) => i).slice(0, vertices.length / 3))
  g.computeVertexNormals()
  return mesh(id, g)
}
part(hat, 'mount', 'bronze', [0, -19, 12], [9, 9, 5], front, disk)
part(hat, 'outline', 'ink', [0, -21, 13], [22, 20.92, 2], front, badge('edging', 0.01))
part(hat, 'star', 'gold', [0, -22.9, 13], [20, 19.02, 2.8], front, badge('starCut', 0.19))
part(hat, 'socket', 'bronze', [0, 0, 22], [16, 16, 5], zero, drum)
part(hat, 'shaft', 'brass', [0, 0, 28], [7, 7, 12], zero, drum)
for (const s of [-1, 1])
  part(hat, s > 0 ? 'keyLeft' : 'keyRight', 'brass', [s * 9, 0, 34], [23, 21, 5.6], front, loop)
part(hat, 'keyHub', 'gold', [0, 0, 33], [9, 7, 9])
const rad = Math.PI / 180
const q = (r) => new T.Quaternion().setFromEuler(new T.Euler(...r.map((x) => x * rad)))
const relative = (a, b) =>
  new T.Euler()
    .setFromQuaternion(q(a).invert().multiply(q(b)))
    .toArray()
    .slice(0, 3)
    .map((x) => x / rad)
function animate(name, fn) {
  const keys = Array.from({ length: 121 }, (_, i) => ({ time: i / 60, value: fn((i % 120) / 60) }))
  parts[name].rotation = keys[0].value
  tracks.push({ target: 'parts.' + name + '.rotation', keys })
}
// A long upbeat, a quick descent and a soft catch. The wrist follows the elbow.
const sin = (t) => Math.sin(Math.PI * t)
function pulse(t) {
  const f = (t + 2) % 1
  const u = f < 0.34 ? f / 0.34 : (1 - f) / 0.66
  return (0.5 - 0.5 * Math.cos(Math.PI * u)) * (0.87 + 0.13 * sin(t + 0.16))
}
animate(h, (t) => [15 * pulse(t - 0.055) - 4, 4.8 * sin(t + 0.32), 7 * sin(t - 0.2)])
for (const s of [-1, 1]) {
  const a = s > 0 ? 'L' : 'R',
    lead = s > 0
  const shoulder = part(null, 'shoulder' + a, 'brass', [s * 27, -2, 82], [20, 20, 20])
  part(shoulder, 'sleeve' + a, 'garnet', [s * 12, -5, -5], [30, 17, 17], [0, s * 21, -s * 22])
  const elbow = part(shoulder, 'elbow' + a, 'bronze', [s * 24, -10, -10], [16, 16, 16])
  part(elbow, 'pivot' + a, 'brass', [s * 6, 0, 0], [13, 13, 5], side, drum)
  part(elbow, 'screw' + a, 'ink', [s * 8, 0, 0], [6, 6, 2], side, disk)
  part(elbow, 'gauntlet' + a, 'burgundy', [0, -13, 0], [16, 16, 24], front, drum)
  part(elbow, 'trim' + a, 'brass', [0, -20, 0], [17.5, 17.5, 3], front, disk)
  part(elbow, 'piping' + a, 'gold', [0, -16, 0], [16.5, 16.5, 1.2], front, rim)
  part(elbow, 'cuff' + a, 'cream', [0, -25, 0], [17, 17, 7], front, drum)
  const hand = part(elbow, 'glove' + a, 'cream', [0, -34, 0], lead ? [18, 17, 18] : [19, 17, 13])
  part(hand, 'thumb' + a, 'cream', [-s * 6, -4, 4], [10, 11, 9])
  for (let i = -1; i <= 1; i++)
    part(
      hand,
      'finger' + a + (i + 1),
      'cream',
      lead ? [3, -6, i * 4] : [i * 5, -8, 2 + 2 * i],
      [lead ? 11 : 6, lead ? 8 : 15, lead ? 5.5 : 7],
      lead ? zero : [-24, 0, i * 10],
    )
  if (lead) {
    part(hand, 'handle', 'bronze', [0, 0, -2], [5.5, 5.5, 26], zero, drum)
    part(hand, 'pommel', 'brass', [0, 0, -15], [7, 7, 7])
    part(hand, 'ferrule', 'gold', [0, 0, 11], [6, 6, 7], zero, drum)
    part(
      hand,
      'baton',
      'snow',
      [0, 0, 44],
      [3.7, 3.7, 62],
      zero,
      turn('wand', [
        [0, 0],
        [1, 0],
        [0.47, 0.985],
        [0.34, 0.996],
        [0, 1],
      ]),
    )
    part(hand, 'tip', 'gold', [0, 0, 74], [3.4, 3.4, 4])
  }
  // Scale only the conducting arm, switching at the zero-velocity upbeat.
  const stroke = (t) => pulse(t) * (Math.sin(Math.PI * t) < 0 ? 0.78 : 1)
  const upper = (t) =>
    lead
      ? [0, -21 + 40 * stroke(t + 0.06), 8 * sin(t)]
      : [0, 15 - 22 * pulse(t - 0.12) + 9 * sin(t), -10 * sin(t)]
  const lower = (t) =>
    lead
      ? [-46 + 65 * stroke(t + 0.02), 0, 6 + 11 * sin(t + 0.34)]
      : [-28 + 29 * pulse(t - 0.14) + 11 * sin(t), 0, -18 - 14 * sin(t - 0.3)]
  const wrist = (t) =>
    lead
      ? [8 + 106 * stroke(t - 0.022), 13 + 12 * sin(t + 0.35) + 20 * stroke(t - 0.022), 0]
      : [-22 + 25 * pulse(t - 0.19), -22 + 15 * sin(t), -20]
  animate(shoulder, upper)
  animate(elbow, (t) => relative(upper(t), lower(t)))
  animate(hand, (t) => relative(lower(t), wrist(t)))
}
const frame = evaluate(scene)
save('Figaro.json', JSON.stringify(scene, null, 2))
const raw = Buffer.from(await glb(frame, { shot: false, motion: { fps: 60 } }))
// Give the three requested meshes their own glTF names and temper metal reflectivity.
const offset = 20 + raw.readUInt32LE(12),
  doc = JSON.parse(raw.toString('utf8', 20, offset))
for (const name of ['shoe_L', 'shoe_R', 'baton']) {
  const node = doc.nodes.find((n) => n.name === name)
  const mesh = doc.meshes[node.mesh]
  if (doc.nodes.filter((n) => n.mesh === node.mesh).length > 1)
    node.mesh = doc.meshes.push({ ...mesh, name }) - 1
  else mesh.name = name
}
for (const m of doc.materials)
  if (m.pbrMetallicRoughness.metallicFactor) m.pbrMetallicRoughness.metallicFactor = 0.68
doc.animations[0].name = 'Nocturne'
const json = Buffer.from(JSON.stringify(doc))
const bytes = Buffer.concat([
  raw.subarray(0, 20),
  json,
  Buffer.alloc(-json.length & 3, 32),
  raw.subarray(offset),
])
bytes.writeUInt32LE(bytes.length, 8)
bytes.writeUInt32LE((json.length + 3) & ~3, 12)
save('result.glb', bytes)
const report = await validateBytes(bytes)
console.log(report.issues.numErrors, report.issues.numWarnings, report.issues.messages.slice(0, 2))
if (report.issues.numErrors || doc.cameras || doc.animations.length !== 1) throw Error('export')
const model = await new GLTFLoader().parseAsync(
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  '',
)
const root = model.scene,
  mixer = new T.AnimationMixer(root),
  clip = model.animations[0]
mixer.clipAction(clip).setLoop(T.LoopOnce, 1).play().clampWhenFinished = true
const first = [],
  extent = new T.Box3(),
  wand = new T.Box3(),
  heights = []
let drift = 0,
  seam = 0
for (let i = 0; i <= 120; i++) {
  mixer.setTime(i / 60)
  root.updateMatrixWorld(true)
  let j = 0
  root.traverse((o) => {
    if (!o.isMesh) return
    const e = o.matrixWorld.elements
    if (!i) first.push(e.slice())
    const d = Math.max(...e.map((x, k) => Math.abs(x - first[j][k])))
    if (o.name.startsWith('shoe_')) drift = Math.max(drift, d)
    if (i === 120) seam = Math.max(seam, d)
    j++
  })
  extent.expandByObject(root, true)
  const point = root.getObjectByName('baton').localToWorld(new T.Vector3(0, 0, 0.5))
  heights.push(point.y)
  wand.expandByPoint(point)
}
console.log({
  duration: clip.duration,
  extent,
  wand,
  drift,
  seam,
  beats: heights.flatMap((y, i) => (y < heights[i - 1] && y < heights[i + 1] ? [i / 60] : [])),
})
if (drift > 1e-7 || seam > 1e-6 || clip.duration !== 2) throw Error('motion')

const excursion = ys => 1000 * (Math.max(...ys) - Math.min(...ys))
const strong = excursion(heights.slice(0, 61)), soft = excursion(heights.slice(60))
const ratio = soft / strong
console.log({ strong, soft, ratio })
if (!(ratio >= 0.4 && ratio <= 0.7)) throw Error('beat ratio')
