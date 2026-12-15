import { readFileSync } from 'node:fs'
import { Vector3 } from 'three'
import { makeSweep as reference } from '../../tests/reference-sweep.ts'
import { makeSweep } from '../../src/physics/broadphase.ts'
import { rigidWasmFile } from '../../src/portable/files.ts'
const wasm = new WebAssembly.Module(readFileSync(rigidWasmFile))
let checksum = 0
for (const count of [64, 256, 1024]) {
  const rows = Array.from({ length: count }, (_, i) => ({
    enabled: true,
    position: new Vector3((i % 32) * 4, Math.floor(i / 32) * 4, 0),
    bound: 2.05,
  }))
  const fixed = rows.slice(0, count / 4),
    moving = rows.slice(count / 4)
  const runs = {
    typescript: reference(fixed, moving),
    native: makeSweep(fixed, moving),
    wasm: makeSweep(fixed, moving, wasm),
  }
  const times = {}
  const passes = Math.ceil(100000 / count)
  for (const [name, run] of Object.entries(runs)) {
    const samples = []
    for (let round = 0; round < 10; round++) {
      const start = performance.now()
      for (let i = 0; i < passes; i++) {
        moving[0].position.x = (i % 32) * 4
        const result = run()
        checksum += name === 'typescript' ? result[0].length : result[1] - result[0]
      }
      if (round) samples.push(((performance.now() - start) * 1000) / passes)
    }
    times[name] = Number(samples.sort((a, b) => a - b)[4].toFixed(2))
  }
  console.log(JSON.stringify({ count, medianMicroseconds: times }))
}
if (!checksum) throw Error('No neighbors')
