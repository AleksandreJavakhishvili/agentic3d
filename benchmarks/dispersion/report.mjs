import { error } from './error.mjs'
import { join } from 'node:path'
const [baseline, trial, ...backends] = process.argv.slice(2)
if (!backends.length) throw Error('Pass baseline and trial directories followed by cpu or metal')
const report = []
for (const backend of backends)
  for (const scene of ['allegra', 'openwork']) {
    const reference = join(baseline, backend, scene + '-reference.png')
    const measure = (dir) =>
      [11, 42, 93].map((seed) => error(reference, join(dir, backend, scene + '-' + seed + '.png')))
    const average = (values) =>
      Object.fromEntries(
        Object.keys(values[0]).map((k) => [
          k,
          Number((values.reduce((s, m) => s + m[k], 0) / values.length).toFixed(4)),
        ]),
      )
    const before = measure(baseline),
      after = measure(trial)
    report.push({
      backend,
      scene,
      before: average(before),
      after: average(after),
      runs: before.map((m, i) => ({ seed: [11, 42, 93][i], before: m, after: after[i] })),
    })
  }
console.log(JSON.stringify(report, null, 2))

for (const { backend, scene, before, after } of report) {
  for (const key of ['chroma', 'rgb', 'luma']) {
    if (after[key] >= before[key])
      throw Error(backend + ' ' + scene + ' did not reduce ' + key + ' error')
  }
}
