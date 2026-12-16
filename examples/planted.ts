// A two-leg weight shift. The legs have no keys. Ankles stay in the boots.
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { Matrix4, Vector3, Mesh, AnimationMixer } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { characterSculpt, type CharacterAssembly, type P } from '../src/characters/sculpt.js'
import { evaluate, glb, openStudio, motionFrames, selfContactSampler } from '../src/sdk.js'
import type { Scene } from '../src/types.js'

const dir = process.argv[2]
if (!dir || !process.env.AGENTIC3D_HOME)
  throw Error('Set a disposable AGENTIC3D_HOME and pass an output directory')
mkdirSync(dir, { recursive: true })
const model: CharacterAssembly = { parts: {}, assets: {}, shapes: {} }
const { parts } = model
function oval(id: string, material: string, position: P, dimensions: P, parent?: string) {
  parts[id] = { shape: 'sphere', material, position, dimensions, parent }
}
const base: P = [0, 0, 210]
oval('body', 'mint', base, [152, 112, 142])
oval('head', 'ivory', [0, -3, 101], [192, 154, 148], 'body')
oval('glass', 'ink', [0, -51, 0], [156, 62, 102], 'head')
oval('button', 'gold', [0, -53, 0], [33, 14, 33], 'body')
const rigs: NonNullable<Scene['rigs']> = {}
for (const side of [-1, 1]) {
  const id = side < 0 ? 'left' : 'right'
  const x = side * 48
  oval(id + 'Eye', 'ice', [side * 31, -80, 5], [15, 9, 32], 'head')
  oval(id + 'Ear', 'gold', [side * 92, 0, 0], [28, 62, 68], 'head')
  oval(id + 'Arm', 'mint', [side * 78, -12, 3], [42, 52, 83], 'body')
  oval(id + 'Hand', 'ivory', [side * 5, -7, -33], [45, 50, 47], id + 'Arm')
  oval(id + 'Boot', 'gold', [x, -11, 26], [72, 104, 50])
  parts[id + 'Sole'] = {
    shape: 'cylinder',
    material: 'ink',
    position: [x, -11, 6],
    dimensions: [67, 98, 12],
  }
  const { sculpt } = characterSculpt(model, { prefix: id })
  const leg = sculpt('leg', 'ink', 28, 42, (a, t) => {
    const radius = 15 + 2 * t
    return [radius * Math.cos(a), radius * Math.sin(a), 156 * t - 78]
  })
  parts[leg].parent = 'body'
  parts[leg].position = [x * 0.75, 0, -117]
  rigs[leg] = {
    root: [0, 0, 78],
    joint: [0, 0, 0],
    tip: [0, 0, -78],
    targetSpace: 'world',
    target: [x, 0, 32],
    pole: [0, -150, 0],
    blend: 54,
  }
}
parts.floor = { shape: 'box', position: [0, 0, -10], dimensions: [4000, 4000, 20], material: 'floor' }
parts.wall = { shape: 'box', position: [0, 470, 250], dimensions: [4000, 20, 1400], material: 'floor' }
const frame = evaluate({
  version: 1,
  name: 'Planted',
  generator: 'assembly',
  parameters: {},
  ...model,
  rigs,
  materials: Object.fromEntries(
    Object.entries({
      mint: '#28a59a',
      ivory: '#fff4d5',
      ink: '#14233b',
      gold: '#fe8233',
      ice: '#a0fff3',
      floor: '#b2bfd4',
    }).map(([id, color]) => [id, { kind: 'matte', color, roughness: 0.44 }]),
  ),
  camera: { eye: [490, -1060, 425], target: [0, 0, 184], span: 460 },
  exposure: 0,
  lights: {
    key: {
      position: [-240, -360, 580],
      target: [0, 0, 180],
      size: 340,
      power: 990000,
      color: '#fff1da',
    },
    rim: { position: [200, 240, 480], target: [0, 0, 220], size: 220, power: 950000, color: '#c9eaff' },
    fill: {
      position: [340, -300, 300],
      target: [0, 0, 180],
      size: 240,
      power: 360000,
      color: '#effaff',
    },
  },
  animation: {
    duration: 2,
    loop: true,
    tracks: [
      {
        target: 'parts.head.rotation',
        interpolation: 'smoothstep',
        keys: [
          [0, 0, 0],
          [6, -8, 10],
          [-3, 0, 0],
          [6, 8, -10],
          [0, 0, 0],
        ].map((value, i) => ({ time: [0, 0.38, 1, 1.38, 2][i], value })),
      },
      ...['leftArm', 'rightArm'].map((name, index) => ({
        target: 'parts.' + name + '.rotation',
        interpolation: 'smoothstep',
        keys: [0, 1, 0, -1, 0].map((s, i) => ({
          time: i / 2,
          value: [-28 * Math.abs(s), s * (index ? 10 : 5), 0],
        })),
      })),
      {
        target: 'parts.body.position',
        interpolation: 'smoothstep',
        keys: [base, [-32, 20, 164], base, [32, 20, 164], base].map((value, i) => ({
          time: i / 2,
          value,
        })),
      },
    ],
  },
})
const times = Array.from({ length: 49 }, (_, i) => i / 24)
let maxSlipMm = 0
for await (const f of motionFrames(frame.scene, times)) {
  for (const [id, rig] of Object.entries(rigs)) {
    const obj = f.model.objects[id]
    const positions = f.model.meshes[obj.mesh].positions
    // The last two vertices are the center points of the end caps.
    const tip = new Vector3()
      .fromArray(positions, positions.length - 6)
      .applyMatrix4(new Matrix4().fromArray(obj.matrix))
    maxSlipMm = Math.max(maxSlipMm, tip.distanceTo(new Vector3(...rig.target)))
  }
}
if (maxSlipMm > 1e-8) throw Error('Ankle drift ' + maxSlipMm)
console.log({ maxSlipMm })
writeFileSync(join(dir, 'planted.json'), JSON.stringify(frame.scene))
const bytes = await glb(frame, { motion: { fps: 24 } })
writeFileSync(join(dir, 'planted.glb'), bytes)
// Check baked motion between authored samples using a separate glTF player.
const loaded = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
const mixer = new AnimationMixer(loaded.scene)
mixer.clipAction(loaded.animations[0]).play()
const limbs = Object.entries(rigs).map(([id, rig]) => {
  const leg = loaded.scene.getObjectByName(id)
  if (!(leg instanceof Mesh) || !leg.geometry.index) throw Error('Missing indexed leg ' + id)
  const positions = new Array<number>(3 * leg.geometry.attributes.position.count)
  const check = selfContactSampler({ positions, indices: Array.from(leg.geometry.index.array) })
  return { leg, rig, check, positions }
})
let exportedSlipMm = 0
for (let i = 0; i <= 192; i++) {
  mixer.setTime(i / 96)
  loaded.scene.updateMatrixWorld()
  for (const { leg, rig, check, positions } of limbs) {
    const point = new Vector3()
    for (let v = 0; v < positions.length / 3; v++)
      leg.getVertexPosition(v, point).toArray(positions, 3 * v)
    const contact = check()
    if (contact.pairs || contact.collapsed)
      throw Error('Exported leg contact at ' + i / 96 + ' s on ' + leg.name)
    const tip = point
      .fromArray(positions, positions.length - 6)
      .applyMatrix4(leg.matrixWorld)
      .multiplyScalar(1000)
    const [x, y, z] = rig.target
    exportedSlipMm = Math.max(exportedSlipMm, tip.distanceTo(new Vector3(x, z, -y)))
  }
}
if (exportedSlipMm > 0.001) throw Error('Exported ankle drift ' + exportedSlipMm)
console.log({ exportedSlipMm })
const studio = openStudio()
try {
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Weight shift',
    scene: frame.scene,
  })
  for (const name of Object.keys(rigs)) {
    const audit = await studio.call('audit_skin', { revision, name, times, selfContact: true })
    if (audit.results[0].selfContact?.failedSamples) throw Error('Contact in ' + name)
    console.log(name, audit.results)
  }
  const movie = await studio.call('movie', {
    revision,
    width: 512,
    height: 512,
    fps: 24,
    samples: 76,
    sampler: 'progressive',
    toneMapping: 'filmic',
    denoise: true,
  })
  copyFileSync(movie.path, join(dir, 'planted.mp4'))
} finally {
  studio.close()
}
