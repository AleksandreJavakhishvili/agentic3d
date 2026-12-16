// Run with a scratch AGENTIC3D_HOME. Creates a new project revision.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openStudio, evaluate, glb } from '../src/sdk.js'
import { patch } from '../src/scene.js'
import lamp from './assembly.json' with { type: 'json' }

const dir = process.argv[2]
if (!dir || !process.env.AGENTIC3D_HOME)
  throw Error('Set a scratch AGENTIC3D_HOME and pass an output directory')
mkdirSync(dir, { recursive: true })
const save = (name: string, value: unknown) =>
  writeFileSync(join(dir, name), JSON.stringify(value, null, 2))
const assembly = Object.fromEntries(
  Object.entries(lamp.parts).map(([name, part]) => [
    name,
    name === 'foot'
      ? part
      : {
          ...part,
          parent: 'foot',
          position: [part.position[0], part.position[1], part.position[2] + 6],
        },
  ]),
)
const scene = {
  ...lamp,
  name: 'Orbital lamp transfer',
  materials: {
    ...lamp.materials,
    slate: { kind: 'matte', color: '#33475b', roughness: 0.64 },
    floor: { kind: 'matte', color: '#a5b4bc', roughness: 0.78 },
  },
  parts: {
    ...assembly,
    rail: { shape: 'box', dimensions: [4, 22, 6], material: 'slate', position: [4, 0, -5] },
    floor: { shape: 'box', dimensions: [500, 500, 2], position: [0, 0, -9], material: 'floor' },
  },
  camera: { eye: [28, -100, 30], target: [0, 0, 2], span: 32 },
  lights: {
    key: { position: [-22, -24, 42], size: 25, power: 9200, color: '#fff4e1' },
    rim: { position: [22, 15, 22], size: 17, power: 6100, color: '#e0efff' },
  },
  animation: {
    duration: 2,
    tracks: [
      {
        target: 'parts.foot.position',
        keys: [
          { time: 0, value: [-20, 0, -6] },
          { time: 2, value: [20, 0, -6] },
        ],
      },
      {
        target: 'parts.rail.position',
        keys: [
          { time: 0, value: [4, 0, -5] },
          { time: 2, value: [-4, 0, -5] },
        ],
      },
    ],
  },
}
const studio = openStudio()
try {
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Transfer path',
    scene: JSON.parse(JSON.stringify(scene)),
  })
  const result = await studio.call('route_motion', {
    revision,
    root: 'foot',
    pairs: Object.keys(assembly).flatMap((first) =>
      ['rail', 'floor'].map((second) => ({ first, second, min: 1 })),
    ),
    directions: ['+z', '-z'],
    maxShiftMm: 6,
    maxOffsetSpeedMmS: 12,
    paddingMm: 0.1,
    hz: 48,
    candidates: [12, 24],
    maxRefinements: 4,
    trajectory: { objects: Object.keys(assembly), hz: 96, toleranceMm: 0.1 },
  })
  save('report.json', result)
  if (!result.changes || !result.delivery?.selected) throw Error('No verified route')
  const source = evaluate(scene)
  const corrected = evaluate(patch(source.scene, result.changes))
  save('source.json', source.scene)
  save('corrected.json', corrected.scene)
  writeFileSync(join(dir, 'source.glb'), await glb(source, { shot: false, motion: { fps: 12 } }))
  writeFileSync(join(dir, 'corrected.glb'), await glb(corrected, result.delivery.selected.options))
  console.log(result.direction, result.peakMm, result.delivery.selected)
  if (process.argv.includes('--movie')) {
    for (const name of ['source', 'corrected']) {
      const movie = await studio.call('movie', {
        revision,
        ...(name === 'corrected' && { changes: result.changes }),
        width: 640,
        height: 320,
        fps: 24,
        samples: 64,
        sampler: 'progressive',
        toneMapping: 'filmic',
        denoise: true,
      })
      copyFileSync(movie.path, join(dir, name + '.mp4'))
    }
  }
} finally {
  studio.close()
}
