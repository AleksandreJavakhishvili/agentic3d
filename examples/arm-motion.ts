// Run with a disposable AGENTIC3D_HOME. The example creates a new project revision.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openStudio, evaluate, glb } from '../src/sdk.js'

const dir = process.argv[2]
if (!dir || !process.env.AGENTIC3D_HOME)
  throw Error('Set a scratch AGENTIC3D_HOME and pass an output directory')
mkdirSync(dir, { recursive: true })
const studio = openStudio()
try {
  const start = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Stage',
    scene: {
      version: 1,
      name: 'Elbow study',
      generator: 'assembly',
      parameters: {},
      materials: {
        clay: { kind: 'matte', color: '#b56846', roughness: 0.47 },
        slate: { kind: 'matte', color: '#233140', roughness: 0.8 },
      },
      parts: {
        wall: {
          shape: 'box',
          material: 'slate',
          position: [150, 240, 140],
          dimensions: [2200, 20, 1400],
        },
      },
      camera: { eye: [140, -950, 190], target: [140, 0, 140], span: 580 },
      lights: {
        key: {
          position: [-125, -270, 410],
          target: [100, 0, 140],
          size: 180,
          power: 980000,
          color: '#ffe5ca',
        },
        rim: {
          position: [335, 120, 240],
          target: [100, 0, 140],
          size: 90,
          height: 320,
          power: 940000,
          color: '#b5dcff',
        },
      },
      exposure: 0,
    },
  })
  const arm = await studio.call('character_arm', {
    base: start.revision,
    label: 'Sculpt',
    name: 'arm',
    material: 'clay',
    shoulder: [0, 0, 300],
    elbow: [0, 0, 0],
    wrist: [270, 0, 20],
    resolution: 80,
  })
  const { revision, rig } = await studio.call('bind_arm', {
    base: arm.revision,
    label: 'Bind',
    name: 'arm',
  })
  const [x, y, z] = rig.tip
  const result = await studio.call('edit', {
    base: revision,
    label: 'Flex',
    changes: {
      animation: {
        duration: 2,
        loop: true,
        tracks: [
          {
            target: 'rigs.arm.target',
            interpolation: 'smoothstep',
            keys: [
              { time: 0, value: rig.tip },
              { time: 1, value: [x - 65, y - 40, z + 240] },
              { time: 2, value: rig.tip },
            ],
          },
        ],
      },
    },
  })
  const audit = await studio.call('audit_skin', {
    revision: result.revision,
    name: 'arm',
    selfContact: true,
    times: Array.from({ length: 49 }, (_, i) => i / 24),
    blends: [80, 100, 120, 140, 160, 180],
  })
  writeFileSync(join(dir, 'audit.json'), JSON.stringify(audit, null, 2))
  const final = audit.changes
    ? await studio.call('edit', {
        base: result.revision,
        label: 'Reduce local folding',
        changes: audit.changes,
      })
    : result
  writeFileSync(join(dir, 'arm.json'), JSON.stringify(final.scene))
  writeFileSync(join(dir, 'arm.glb'), await glb(evaluate(final.scene), { motion: { fps: 12 } }))
  const movie = await studio.call('movie', {
    revision: final.revision,
    width: 640,
    height: 480,
    fps: 24,
    samples: 64,
    sampler: 'progressive',
    toneMapping: 'filmic',
    denoise: true,
  })
  copyFileSync(movie.path, join(dir, 'arm.mp4'))
} finally {
  studio.close()
}
