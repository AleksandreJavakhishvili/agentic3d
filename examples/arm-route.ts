// Use a scratch project. Keep the wrist fixed as a ball travels past the elbow.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Matrix4, Vector3 } from 'three'
import { openStudio, evaluate, glb, auditGlbTrajectory } from '../src/sdk.js'
import { frameSampler, patch } from '../src/scene.js'
import { armStage } from './arm-stage.js'

const dir = process.argv[2]
if (!dir || !process.env.AGENTIC3D_HOME)
  throw Error('Set a scratch AGENTIC3D_HOME and pass an output directory')
mkdirSync(dir, { recursive: true })
const save = (name: string, data: unknown) =>
  writeFileSync(join(dir, name), JSON.stringify(data, null, 2))
const studio = openStudio()
try {
  const arm = await armStage(studio, 40)
  const { revision, scene } = await studio.call('edit', {
    base: arm.revision,
    label: 'Fixed wrist and moving ball',
    changes: {
      rigs: { arm: { targetSpace: 'world', target: [270, 0, 20], tipRotation: [0, 0, 0], blend: 115 } },
      camera: { eye: [185, -530, 900], target: [40, 0, 120], span: 580 },
      materials: { ball: { kind: 'matte', color: '#40a9b4', roughness: 0.26 } },
      parts: {
        wall: { dimensions: [4200, 20, 4200] },
        ball: { shape: 'sphere', dimensions: [70, 70, 70], position: [-210, 0, 0], material: 'ball' },
      },
      animation: {
        duration: 2,
        tracks: [
          {
            target: 'parts.ball.position',
            interpolation: 'smoothstep',
            keys: [
              { time: 0, value: [-210, 0, 0] },
              { time: 1, value: [-10, 0, 0] },
              { time: 2, value: [-210, 0, 0] },
            ],
          },
        ],
      },
    },
  })
  const frame = evaluate(scene)
  const model = frameSampler(frame)(0).model
  const { mesh, matrix } = model.objects.arm
  const xyz = model.meshes[mesh].positions
  const pose = new Matrix4().fromArray(matrix)
  // Take three distinct points on the distal surface, beyond the tip blend.
  const distal = Array.from({ length: xyz.length / 3 }, (_, vertex) => ({
    vertex,
    point: new Vector3().fromArray(xyz, vertex * 3).applyMatrix4(pose),
  })).filter(({ point }) => point.x > 270 && point.z < 20)
  const pins = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, -1, 0)].map((axis) => {
    const { vertex, point } = distal.reduce((a, b) => (a.point.dot(axis) > b.point.dot(axis) ? a : b))
    return {
      object: 'arm',
      vertex,
      anchorMm: point.toArray() as [number, number, number],
      start: 0,
      end: 2,
      toleranceMm: 0.01,
    }
  })
  if (new Set(pins.map((p) => p.vertex)).size !== 3) throw Error('Expected distinct wrist vertices')
  const trajectory = { objects: ['arm'], pins, hz: 96, toleranceMm: 0.3 }
  const input = {
    revision,
    name: 'arm',
    poleHz: 24,
    trajectory,
    pairs: [{ first: 'arm', second: 'ball', min: 5 }],
    hz: 48,
    candidates: [24, 48],
    anglesDeg: [15, 30, 45, -45, 60, -60],
    maxRefinements: 2,
  }
  const report = await studio.call('route_limb', input)
  save('search.json', report)
  console.log(report.attempts)
  if (!report.changes || !report.delivery?.selected) throw Error('No verified route')
  const final = evaluate(patch(frame.scene, report.changes))
  const bytes = await glb(final, report.delivery.selected.options)
  const audit = await auditGlbTrajectory(final, bytes, { ...trajectory, hz: 137 })
  save('trajectory.json', audit)
  console.log(
    audit.passed,
    audit.results[0],
    audit.contacts.map((c) => c.delivered.driftMm),
  )
  if (!audit.passed || audit.sha256 !== report.delivery.selected.sha256)
    throw Error('Trajectory regression')
  save('source.json', frame.scene)
  save('corrected.json', final.scene)
  writeFileSync(join(dir, 'corrected.glb'), bytes)
  if (process.argv.includes('--movie'))
    for (const name of ['source', 'corrected']) {
      const movie = await studio.call('movie', {
        revision,
        ...(name === 'corrected' && { changes: report.changes }),
        width: 480,
        height: 480,
        fps: 24,
        samples: 32,
        sampler: 'progressive',
        toneMapping: 'filmic',
        denoise: true,
      })
      copyFileSync(movie.path, join(dir, name + '.mp4'))
    }
} finally {
  studio.close()
}
