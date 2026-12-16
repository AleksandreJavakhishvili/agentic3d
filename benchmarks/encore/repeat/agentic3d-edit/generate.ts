// From studio: AGENTIC3D_HOME=$(mktemp -d) node --import tsx benchmarks/encore/repeat/agentic3d-edit/generate.ts
import { writeFileSync } from 'node:fs'
import { auditGlbMotion, auditGlbVisibility, evaluate, glb } from '../../../../src/sdk.js'
type V = [number, number, number]
const camera = { eye: [480, -1100, 420], target: [0, 0, 107], span: 340 }
const parts: Record<string, any> = {},
  shapes: Record<string, any> = {},
  tracks: any[] = []
const paint = (color: string, roughness = 0.26, kind = 'matte') => ({ kind, color, roughness })
const materials = {
  burgundy: paint('#630f29', 0.22),
  claret: paint('#902441', 0.23),
  black: paint('#170e18', 0.19),
  gold: paint('#ffc463', 0.25, 'metal'),
  bronze: paint('#b6692e', 0.31, 'metal'),
  china: paint('#fff0cf', 0.3),
  glow: paint('#fffef5', 0.23),
  cherry: paint('#c71b3b'),
  coral: paint('#f46c55'),
  amber: paint('#ffac2d'),
  mouth: paint('#51162a'),
}
function ball(
  id: string,
  material: string,
  position: V,
  dimensions: V,
  parent?: string,
  rotation?: V,
  asset?: string,
) {
  parts[id] = {
    shape: asset ? 'procedural' : 'sphere',
    material,
    position,
    dimensions,
    parent,
    rotation,
    asset,
  }
  return id
}
function turn(id: string, m: string, p: V, d: V, parent?: string, r?: V, profile?: number[][]) {
  shapes[id] = {
    kind: 'lathe',
    segments: 64,
    profile: profile ?? [
      [0, 0],
      [0.91, 0],
      [0.975, 0.035],
      [1, 0.1],
      [1, 0.9],
      [0.975, 0.965],
      [0.91, 1],
      [0, 1],
    ],
  }
  return ball(id, m, p, d, parent, r, id)
}
function line(id: string, m: string, path: V[], radius: number, parent: string) {
  shapes[id] = { kind: 'sweep', path, radius, segments: 16 }
  const lo = [0, 1, 2].map((i) => Math.min(...path.map((v) => v[i])) - radius)
  const hi = [0, 1, 2].map((i) => Math.max(...path.map((v) => v[i])) + radius)
  return ball(
    id,
    m,
    lo.map((a, i) => (a + hi[i]) / 2) as V,
    lo.map((a, i) => hi[i] - a) as V,
    parent,
    undefined,
    id,
  )
}
const range = (n: number, f: (i: number) => any) => Array.from({ length: n }, (_, i) => f(i))
const front: V = [90, 0, 0],
  side: V = [0, 90, 0]
const ring = range(48, (i) => [12 * Math.cos((i * Math.PI) / 24), 12 * Math.sin((i * Math.PI) / 24)])
shapes.loop = {
  kind: 'extrude',
  polygon: ring,
  holes: [ring.map(([x, y]) => [x * 0.61, y * 0.61]).reverse()],
  depth: 5,
  bevel: 0.85,
  creaseAngle: 38,
}
const sides = [-1, 1]
for (const s of sides) {
  const tag = s > 0 ? 'L' : 'R'
  const sole = turn('shoe_' + tag, 'black', [17 * s, -6, 3], [31, 46, 6], undefined, [0, 0, s * 13])
  turn('welt' + tag, 'gold', [0, 0, 3], [30, 45, 2], sole)
  ball('toe' + tag, 'burgundy', [0, -1, 8], [30, 43, 16], sole)
  ball('spat' + tag, 'china', [0, 5, 14], [23, 26, 19], sole)
  turn('boot' + tag, 'claret', [0, 5, 24], [19, 20, 22], sole)
  for (const z of [20, 30]) turn('garter' + tag + z, 'gold', [0, 5, z], [20, 21, 3], sole)
  ball('pin' + tag, 'gold', [10 * s, 2, 14], [4, 4, 4], sole)
  ball('leg' + tag, 'bronze', [s * 16, 0, 39], [17, 18, 21])
}
const body = ball('waist', 'burgundy', [0, 0, 51], [58, 47, 28])
turn('jacket', 'burgundy', [0, 0, 24], [74, 61, 69], body, undefined, [
  [0, 0],
  [24, 0],
  [30, 2],
  [34, 6],
  [36, 12],
  [37, 20],
  [36.6, 28],
  [35, 38],
  [32, 49],
  [29, 56],
  [25, 62],
  [19, 67],
  [13, 69],
  [0, 69],
])
turn('hem', 'gold', [0, 0, 0.5], [71, 59, 2.4], body)
turn('piping', 'claret', [0, 0, 4], [72, 60, 3], body)
ball('bib', 'china', [0, -23, 28], [38, 16, 48], body, [-9, 0, 0])
for (const s of sides) {
  const t = s > 0 ? 'L' : 'R'
  ball('tail' + t, 'burgundy', [s * 16, 23, 0], [25, 13, 58], body, [22, -s * 15, 0])
  ball('lapel' + t, 'claret', [s * 16, -23, 30], [12, 9, 44], body, [-11, s * 19, s * 15])
  line(
    'braid' + t,
    'gold',
    [
      [s * 8, -29, 11],
      [s * 14, -29, 24],
      [s * 22, -26, 39],
      [s * 20, -25, 45],
    ],
    0.85,
    body,
  )
  for (let i = 0; i < 3; i++) {
    const x = s * (16 + i * 3),
      y = [-27, -26, -23.6][i]
    turn('stud' + t + i, 'gold', [x, y, 12 + i * 9], [5, 5, 3], body, [90, s * 26, 0])
  }
  ball('bow' + t, 'cherry', [s * 9, -32, 43], [20, 11, 15], body, [0, -s * 10, 0])
  ball('fold' + t, 'mouth', [s * 9, -37, 43], [8, 2, 2.5], body, [0, -s * 10, 0])
}
ball('knot', 'cherry', [0, -37, 43], [12, 10, 12], body)
ball('ruby', 'gold', [0, -41, 43], [6, 3, 6], body)
turn('collar', 'gold', [0, 0, 54], [48, 44, 9], body)
// Key shaft rises diagonally from a socket on the back plate
const shaft = turn('socket', 'bronze', [24, 20, 49], [17, 17, 16], body, [-10, 43, 0])
turn('axle', 'gold', [0, 0, 28], [7, 7, 52], shaft)
for (const z of [6, 12, 40, 46])
  turn('ferrule' + z, 'gold', [0, 0, z], [z === 6 ? 19 : 12, z === 6 ? 19 : 12, 3], shaft)
ball('hub', 'gold', [0, 0, 55], [14, 7, 16], shaft)
for (const s of sides)
  ball(s > 0 ? 'treble' : 'bass', 'gold', [s * 11, 0, 59], [25, 25, 5], shaft, front, 'loop')
turn('hubBolt', 'bronze', [0, -4, 55], [7, 7, 2], shaft, front)
turn('hubPearl', 'gold', [0, -5, 55], [4, 4, 2], shaft, front)
// Porcelain face, inset eyes and painted brows
const head = ball('head', 'burgundy', [0, -2, 87], [91, 78, 79], body)
for (const s of sides) {
  const t = s > 0 ? 'L' : 'R'
  ball('cheek' + t, 'china', [s * 14, -25, -3], [47, 33, 57], head, [0, s * 9, s * 18])
  ball('eye' + t, 'black', [s * 15, -41, 0], [12, 6.5, 16], head, [0, 0, s * 13])
  ball('spark' + t, 'glow', [s * 15 - 1.6, -44, 3.3], [4, 2, 4], head)
  ball('glint' + t, 'glow', [s * 15 + 2, -44, -2], [1.7, 1, 1.7], head)
  ball('rouge' + t, 'coral', [s * 24, -37.8, -9], [10, 3.4, 5], head, [0, 0, s * 30])
  line(
    'brow' + t,
    'burgundy',
    range(12, (i) => {
      let u = i / 11
      return [
        s * (9 + 12 * u),
        -40.1 + 1.35 * u + s * 0.85 + 0.9 * Math.sin(u * Math.PI),
        12.5 + 3 * Math.sin(u * Math.PI) + s * 1.7 - u * 1.6,
      ]
    }),
    1.35,
    head,
  )
  turn('ear' + t, 'bronze', [s * 43, 0, -2], [23, 23, 6], head, side)
  turn('earRim' + t, 'gold', [s * 46, 0, -2], [20, 20, 4], head, side)
  turn('earCap' + t, 'claret', [s * 48, 0, -2], [15, 15, 3], head, side)
  turn('screw' + t, 'gold', [s * 50, 0, -2], [8, 8, 2], head, side)
  ball('slot' + t, 'bronze', [s * 51, 0, -2], [1, 6, 1.6], head, [35, 0, 0])
}
ball('chin', 'china', [0, -25, -14], [57, 28, 33], head)
ball('lowerBill', 'amber', [0, -42, -13], [14, 13, 8], head, [14, 0, 0])
ball('song', 'mouth', [0, -44, -10], [16, 13, 6], head)
ball('bill', 'amber', [0, -44, -7], [21, 18, 9], head, [-9, 0, 0])
const hat = turn('brim', 'black', [-9, 2, 34], [65, 59, 5], head, [5, -13, -5])
turn('fillet', 'gold', [0, 0, 0], [66, 60, 1.6], hat)
turn('crown', 'burgundy', [0, 0, 15], [48, 44, 28], hat, undefined, [
  [0, 0],
  [20, 0],
  [20, 8],
  [21, 16],
  [24, 25],
  [24, 27],
  [23, 28],
  [0, 28],
])
turn('ribbon', 'cherry', [0, 0, 7], [43, 40, 9], hat)
for (const z of [3, 11, 28])
  turn('trim' + z, 'gold', [0, 0, z], [z === 28 ? 48 : 44, z === 28 ? 44 : 41, 1.5], hat)
// Raised five-point badge with a dark enamel edge over the hat ribbon.
const star = range(10, (i) => {
  const angle = (i * Math.PI) / 5
  const r = i % 2 ? 5.1 : 12
  return [-r * Math.sin(angle), r * Math.cos(angle)]
})
shapes.badge = { kind: 'extrude', polygon: star, depth: 3, bevel: 0.38, creaseAngle: 38 }
ball('badgeEdge', 'black', [0, -20.6, 16], [24, 23, 4], hat, front, 'badge')
ball('star', 'gold', [0, -23, 16], [21.8, 20.8, 2.6], hat, front, 'badge')
for (const s of sides) {
  const t = s > 0 ? 'L' : 'R'
  const root = ball('pivot' + t, 'bronze', [s * 31, -5, 43], [21, 21, 21], body, [0, 0, -s * 23])
  const arm = ball('arm' + t, 'gold', [0, 0, 0], [22, 22, 22], root)
  turn('sleeve' + t, 'claret', [0, 0, -14], [20, 20, 22], arm, undefined, [
    [0, 0],
    [7, 0],
    [8, 2],
    [10, 16],
    [10, 20],
    [9, 22],
    [0, 22],
  ])
  for (const z of [9, 21])
    turn('cord' + t + z, 'gold', [0, 0, -z], [z === 9 ? 21 : 18, z === 9 ? 21 : 18, 2], arm)
  const elbow = ball('elbow' + t, 'bronze', [0, 0, -26], [16, 16, 16], arm)
  turn('hinge' + t, 'gold', [0, -6, 0], [13, 13, 5], elbow, front)
  turn('inlay' + t, 'black', [0, -9, 0], [7, 7, 2], elbow, front)
  turn('forearm' + t, 'burgundy', [0, 0, -13], [17, 17, 18], elbow)
  turn('cuff' + t, 'gold', [0, 0, -20], [20, 20, 7], elbow)
  turn('lace' + t, 'china', [0, 0, -24], [17, 17, 4], elbow)
  const hand = ball('hand' + t, 'china', [0, 0, -31], [18, 16, 18], elbow)
  if (s < 0) {
    turn('grip', 'bronze', [0, 0, 2], [7, 7, 30], hand)
    ball('pommel', 'gold', [0, 0, 16], [9, 9, 8], hand)
    turn('guard', 'gold', [0, 0, -11], [10, 10, 4], hand)
    turn('baton', 'glow', [0, 0, -42], [5, 5, 60], hand, undefined, [
      [0, 0],
      [1.5, 0],
      [1.7, 1],
      [2.5, 58],
      [2.5, 60],
      [0, 60],
    ])
    ball('tip', 'gold', [0, 0, -72], [5, 5, 5], hand)
    ball('thumbR', 'china', [5, -6, -3], [10, 9, 12], hand, [0, -35, 0])
    for (let i = 0; i < 3; i++) ball('digit' + i, 'china', [-3, -5, 5 - i * 5], [11, 8, 6], hand)
  } else {
    ball('thumbL', 'china', [-7, -1, -4], [9, 11, 16], hand, [0, 32, 0])
    for (let i = 0; i < 3; i++)
      ball('finger' + i, 'china', [i * 5 - 4, -1, -10], [7, 12, 16 - i * 2], hand, [0, 10 - i * 10, 0])
  }
}
// Periodic Hermite curves. Each row is [seconds, pitch, roll, yaw].
function pose(name: string, rows: number[][]) {
  const n = rows.length
  function at(i: number) {
    let [t, ...v] = rows[(i + n) % n]
    return [t + 2 * Math.floor(i / n), ...v]
  }
  function sample(t: number) {
    let i = rows.findLastIndex((k) => k[0] <= t)
    const a = at(i - 1),
      b = at(i),
      c = at(i + 1),
      d = at(i + 2),
      h = c[0] - b[0],
      u = (t - b[0]) / h
    return [1, 2, 3].map(
      (j) =>
        b[j] +
        (c[j] - b[j]) * u * u * (3 - 2 * u) +
        h *
          u *
          (1 - u) *
          (((1 - u) * (c[j] - a[j])) / (c[0] - a[0]) - (u * (d[j] - b[j])) / (d[0] - b[0])),
    )
  }
  parts[name].rotation = sample(0)
  tracks.push({
    target: 'parts.' + name + '.rotation',
    interpolation: 'linear',
    keys: range(121, (i) => ({ time: i / 60, value: sample((i % 120) / 60) })),
  })
}
pose('waist', [
  [0, 0, -3, 5],
  [0.4, 6, -5, 8],
  [0.78, 1, 2, 1],
  [1.06, -2, 4, -3],
  [1.42, 4, 1, 3],
  [1.75, 0, -1, 5],
])
pose('head', [
  [0, -6, 7, 5],
  [0.22, -5, 4, 8],
  [0.45, 9, 1, 9],
  [0.72, -2, -4, 11],
  [1, -6, -8, 13],
  [1.22, -4, -5, 10],
  [1.45, 7, -2, 4],
  [1.75, -1, 5, 2],
])
pose('pivotR', [
  [0, 0, 0, 11],
  [0.31, 0, 0, 19],
  [0.56, 0, 0, 10],
  [1, 0, 0, 15],
  [1.4, 0, 0, 26],
  [1.77, 0, 0, 13],
])
pose('armR', [
  [0, -15, 55, 0],
  [0.12, -14, 57, 0],
  [0.37, -29, 25, 0],
  [0.6, -21, 40, 0],
  [0.81, -17, 44, 0],
  [1.1, -15, 51, 0],
  [1.37, -22, 34, 0],
  [1.65, -19, 44, 0],
])
pose('elbowR', [
  [0, 0, 67, 0],
  [0.15, 0, 68, 0],
  [0.39, 0, 47, 0],
  [0.64, 0, 56, 0],
  [0.84, 0, 59, 0],
  [1.13, 0, 64, 0],
  [1.39, 0, 54, 0],
  [1.7, 0, 57, 0],
])
pose('handR', [
  [0, 5, 39, 0],
  [0.18, 5, 42, 0],
  [0.41, 9, 17, 0],
  [0.65, 6, 30, 0],
  [0.84, 5, 33, 0],
  [1.16, 5, 32, 0],
  [1.41, 7, 24, 0],
  [1.65, 6, 33, 0],
])
pose('armL', [
  [0, -23, -46, 0],
  [0.5, -22, -24, 0],
  [0.95, -10, -62, 0],
  [1.17, -12, -59, 0],
  [1.55, -28, -30, 0],
])
pose('elbowL', [
  [0, 0, -54, 0],
  [0.52, 0, -41, 0],
  [0.99, 0, -59, 0],
  [1.27, 0, -57, 0],
  [1.59, 0, -38, 0],
])
pose('handL', [
  [0, 12, -22, 10],
  [0.57, 9, 10, 0],
  [1.1, 8, -24, 18],
  [1.63, 12, 8, 6],
])
const frame = evaluate({
  version: 1,
  name: 'Pip • The Pocket Philharmonic II',
  generator: 'assembly',
  parameters: {},
  camera,
  lights: {},
  exposure: 0,
  materials,
  shapes,
  parts,
  animation: { duration: 2, loop: true, tracks },
})
const planted = ['shoe_L', 'shoe_R']
const bytes = await glb(frame, {
  shot: false,
  motion: { fps: 60 },
  interchange: { clipName: 'Allegretto', namedMeshes: [...planted, 'baton'], metalFactor: 0.64 },
})
writeFileSync(new URL('scene.json', import.meta.url), JSON.stringify(frame.scene, null, 2))
writeFileSync(new URL('result.glb', import.meta.url), bytes)
const motion = await auditGlbMotion(bytes, { planted, loop: ['baton', 'head', 'handL'] })
const view = await auditGlbVisibility(bytes, {
  subjects: ['baton'],
  cameras: [frame.scene.camera],
  hz: 60,
})
const badge = await auditGlbVisibility(bytes, {
  subjects: ['star'],
  cameras: [frame.scene.camera],
  hz: 60,
})
console.log(badge.results[0].leastVisible)
console.log({ motion: motion.passed, view: view.results[0].leastVisible, hash: motion.sha256 })
if (!badge.passed || !motion.passed || !view.passed) throw Error('Check motion and visibility')

// Independently play the delivered clip in glTF metres.
const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js')
const { AnimationMixer, LoopOnce, Vector3, Box3 } = await import('three')
const model = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
const [clip] = model.animations
if (model.animations.length !== 1 || clip.duration !== 2 || model.cameras.length)
  throw Error('Unexpected clip or camera')
const mixer = new AnimationMixer(model.scene)
const action = mixer.clipAction(clip).setLoop(LoopOnce, 1)
action.clampWhenFinished = true
action.play()
const tip = model.scene.getObjectByName('tip')!
const heights = []
const bounds = new Box3()
for (let i = 0; i <= 480; i++) {
  mixer.setTime(i / 240)
  heights.push(tip.getWorldPosition(new Vector3()).y * 1000)
  if (i % 20 === 0) bounds.expandByObject(model.scene, true)
}
const swing = (a: number[]) => Math.max(...a) - Math.min(...a)
const first = swing(heights.slice(0, 241)),
  second = swing(heights.slice(240))
console.log({ first, second, ratio: second / first, bounds })
if (second / first < 0.4 || second / first > 0.7) throw Error('Check downbeats')
