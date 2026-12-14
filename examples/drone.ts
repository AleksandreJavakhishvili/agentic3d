import { copyFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { openStudio } from '../src/sdk.js'
import example from './drone.json' with { type: 'json' }
import { droneSchema } from '../src/drone/scenario.js'

const studio = openStudio()
try {
  await copyFile((await studio.call('package_motion_lab', {})).html, resolve('../Motion Lab.html'))
  const flight = droneSchema.parse(example)
  const pkg = await studio.call('package_drone', flight)
  const target = resolve('../Drone Park.html')
  await copyFile(pkg.html, target)
  const replay = await studio.call('drone_simulate', { ...flight, stride: 60 })
  console.log(target, replay.summary)
  const cases = Array.from({ length: 100 }, (_, i) => {
    const speed = i * 0.025,
      angle = ((i % 10) * Math.PI) / 5
    return {
      wind: [speed * Math.cos(angle), speed * Math.sin(angle), 0] as [number, number, number],
      gust: speed * 0.3,
      seed: i,
    }
  })
  const sweep = await studio.call('drone_sweep', {
    config: flight.config,
    inputs: [{ ticks: 1200 }],
    cases,
    report: true,
  })
  await copyFile(sweep.html!, resolve('../Drone Weather.html'))
  console.log(sweep.results.length, 'weather cases')
} finally {
  studio.close()
}
