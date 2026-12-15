import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ringsideModel } from '../../examples/ringside-model.js'

const scene = ringsideModel()
scene.camera = { eye: [0, -500, 151], target: [0, 0, 151], span: 174 }
scene.lights = {
  key: { position: [-45, -125, 274], target: [0, 0, 150], size: 116, power: 245000, color: '#fff2e6' },
  fill: { position: [105, -115, 166], target: [45, 0, 150], size: 100, power: 85000, color: '#d2e1ff' },
  red: { position: [-130, 60, 218], target: [-62, 0, 145], size: 68, power: 185000, color: '#ff4053' },
  blue: { position: [130, 60, 218], target: [62, 0, 145], size: 68, power: 185000, color: '#568aff' },
}
writeFileSync(join(process.argv[2], 'scene.json'), JSON.stringify(scene))
