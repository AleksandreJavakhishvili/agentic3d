import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { prepare } from '../catalog/setup.mjs'
export function fixture() {
  const scene = JSON.parse(readFileSync(new URL('../../examples/beacon-steps.json', import.meta.url)))
  delete scene.game
  delete scene.physics
  scene.name = 'Beacon hop'
  scene.parts = Object.fromEntries(
    Object.entries(scene.parts).filter(
      ([key, p]) => key === 'pip' || p.parent === 'pip' || key === 'pier0',
    ),
  )
  scene.parts.pip.position = [0, 0, 5]
  scene.parts.pier0.position = [0, 0, -1]
  scene.camera = { eye: [25, -80, 27], target: [0, 0, 8], span: 23 }
  return scene
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (let i = 0; i < 2; i++)
    console.log(prepare(process.env.AGENTIC3D_BASELINE ? 'prior' : 'delivery', fixture(), 'hop'))
}
