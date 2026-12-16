// Run with node --import tsx. Writes scene.json and result.glb in the working directory.
// Millimetres, Z up, front -Y. Local XYZ degrees. Children follow pivots without inheriting dimensions.
import { writeFileSync } from 'node:fs'
import { auditGlbMotion, auditGlbVisibility, evaluate, glb } from '../src/sdk.js'

const camera = { eye: [50, -320, 110], target: [0, 0, 50], span: 140 }
const frame = evaluate({
  version: 1,
  name: 'Signal',
  generator: 'assembly',
  parameters: {},
  camera,
  lights: {},
  exposure: 0,
  materials: {
    ink: { kind: 'matte', color: '#173257', roughness: 0.3 },
    brass: { kind: 'metal', color: '#ffbd68', roughness: 0.25 },
  },
  // Primitive full sizes. Cylinders and cones run along Z. Up to 512 animated parts.
  parts: {
    stand: { shape: 'cylinder', material: 'ink', position: [0, 0, 24], dimensions: [26, 26, 48] },
    joint: { shape: 'sphere', material: 'brass', position: [0, 0, 52], dimensions: [22, 22, 22] },
    pointer: {
      parent: 'joint',
      shape: 'cone',
      material: 'brass',
      position: [0, 0, 28],
      dimensions: [12, 12, 44],
    },
  },
  interchange: { clipName: 'Sweep', namedMeshes: ['pointer'], metalFactor: 0.7 },
  animation: {
    duration: 2,
    loop: true,
    tracks: [
      {
        target: 'parts.joint.rotation',
        interpolation: 'smootherstep',
        keys: [-55, 55, -55].map((angle, time) => ({ time, value: [0, angle, 0] })),
      },
    ],
  },
})
const bytes = await glb(frame, {
  shot: false,
  motion: { fps: 30 },
})
const motion = await auditGlbMotion(bytes, { planted: ['stand'], loop: ['pointer'] })
const shot = await auditGlbVisibility(bytes, { subjects: ['pointer'], cameras: [frame.scene.camera] })
console.log({ motion: motion.passed, view: shot.results[0].leastVisible, hash: motion.sha256 })
if (!motion.passed || !shot.passed) throw Error('Check motion and visibility')
writeFileSync('scene.json', JSON.stringify(frame.scene, null, 2))
writeFileSync('result.glb', bytes)
