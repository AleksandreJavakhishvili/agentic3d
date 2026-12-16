// Recheck the two repeated A/B assignments independently of either artist.
import { readFileSync, writeFileSync } from 'node:fs'
import { usage, scenarios } from '../../tools/agent-cost.mjs'
import { score, revisionTargets } from './score.mjs'
const file = (name) => new URL(name, import.meta.url)
const names = ['a1', 'b1', 'a2', 'b2']
const logs = process.argv.slice(2)
if (logs.length && logs.length !== names.length) throw Error('Provide no logs or one each for ' + names)
const saved = logs.length ? null : JSON.parse(readFileSync(file('trials.json')))
const tasks = {}
for (const [i, id] of names.entries()) {
  const counters = saved ? saved.tasks[id].counters : await usage(logs[i], { timing: true })
  const playback = await score(file(id + '/result.glb'), revisionTargets)
  if (saved && playback.sha256 !== saved.tasks[id].playback.sha256)
    throw Error('Artifact changed: ' + id)
  if (
    playback.bodyTargetMm > 0.5 ||
    playback.linkGapMm > 0.5 ||
    playback.yawTargetDeg > 0.01 ||
    playback.backwardKneeMm > 0.001 ||
    playback.loopVertexMm > 0.001 ||
    playback.plantDriftMm > 0.001 ||
    playback.bodyAttachmentMm > 0.5 ||
    playback.faceAttachmentMm > 0.5 ||
    playback.sizeMm > 0.001
  )
    throw Error('Failed playback ' + id)
  tasks[id] = { counters, playback }
}
if (new Set(Object.values(tasks).map((t) => t.counters.model)).size !== 1) throw Error('Model mismatch')
const totals = ['a', 'b'].map((group) => {
  const a = tasks[group + '1'].counters,
    b = tasks[group + '2'].counters
  return Object.fromEntries(
    ['elapsedMs', 'calls', 'input', 'cached', 'uncached', 'output', 'total'].map((k) => [
      k,
      a[k] + b[k],
    ]),
  )
})
const rates = [1, 0.1, 5]
const costs = scenarios(totals, rates)
if (logs.length)
  writeFileSync(file('trials.json'), JSON.stringify({ tasks, totals, rates, costs }, null, 2) + '\n')
console.table(
  Object.fromEntries(
    names.map((id) => [id, { ...tasks[id].counters, linkGapMm: tasks[id].playback.linkGapMm }]),
  ),
)
console.log({ totals, costs })
