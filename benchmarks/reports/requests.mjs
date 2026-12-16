import { readFileSync } from 'node:fs'
import { rotatingLoads, supportCheck } from '../sway/loads.mjs'
const read = (path) => readFileSync(new URL(path, import.meta.url))
const robot = JSON.parse(read('../sway/agentic3d/result.json'))
const { hz, ...support } = supportCheck(rotatingLoads(robot.parts), 24)
export const runs = [
  {
    kind: 'sway',
    scene: robot,
    original: '../sway/agentic3d/result.glb',
    object: 'body',
    axis: 'z',
    ratio: 0.72,
    planted: ['leftSole', 'rightSole', 'leftBoot', 'rightBoot', 'leftAnkle', 'rightAnkle'],
    solve: ['left', 'right'].map((side) => ({
      parts: ['Hip', 'Thigh', 'Knee', 'Shin', 'Ankle'].map((p) => side + p),
      bend: [0, -1, 0],
    })),
    orientation: 'head',
    support: { ...support, rates: [hz, 48, 120, 240] },
  },
  {
    kind: 'feeder',
    scene: JSON.parse(read('../feeder/source.json')),
    original: '../feeder/original.glb',
    object: 'carriage',
    axis: 'x',
    ratio: 0.8,
    planted: ['bed', 'stand', 'pivot'],
    solve: [{ parts: ['pivot', 'beam', 'hinge', 'rod', 'slider'], bend: [0, 0, 1] }],
    orientation: 'carriage',
    minMm: 30,
  },
]
export function request({
  kind,
  scene,
  original,
  object,
  axis,
  ratio,
  planted,
  solve,
  orientation,
  support,
  minMm = 0,
}) {
  const all = Object.keys(scene.parts)
  return {
    object,
    axis,
    controls: [`parts.${object}.position`],
    reference: { start: 0, end: 1 },
    window: { start: 1, end: 2 },
    ratio,
    smooth: true,
    motion: { fps: 72 },
    solve,
    support,
    maxAttempts: 3,
    retryWithoutFade: true,
    geometry: {
      loop: all,
      planted,
      substeps: 10,
      toleranceMm: 0.5,
      bends: solve.map(({ parts, bend }) => ({
        joints: [parts[0], parts[2], parts[4]],
        direction: bend,
        minMm,
      })),
    },
    referenceGlb: read(original),
    compare: {
      checks: [
        { objects: all, end: 1 },
        {
          objects: kind === 'feeder' ? [object, 'pointer'] : [object],
          start: 1,
          mode: 'center',
          gain: ratio,
        },
        { objects: [orientation], mode: 'basis' },
      ],
    },
  }
}

export function feederEdit(rates) {
  const feeder = runs.find((r) => r.kind === 'feeder')
  const support = {
    objects: ['frontLeft', 'frontRight', 'backLeft', 'backRight'],
    planeZ: 0,
    loads: [{ object: 'carriage', kg: 1 }],
    inertial: { gravityMmS2: [0, 0, -9810] },
    minMargin: 15,
    rates,
  }
  return { scene: feeder.scene, input: { ...request(feeder), support } }
}
