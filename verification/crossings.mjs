import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { sphereEntry } from '../src/physics/sphere-crossing.ts'

const cases = JSON.parse(readFileSync(0, 'utf8'))
const results = cases.map(([p, v, a, radius]) => {
  const time = sphereEntry(new Vector3(...p), new Vector3(...v), new Vector3(...a), radius)
  if (time !== undefined && !Number.isFinite(time)) throw Error('Invalid entry time')
  return time ?? null
})
console.log(JSON.stringify(results))
