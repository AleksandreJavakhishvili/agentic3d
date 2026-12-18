import { existsSync } from 'node:fs'
import { cases, backdrop, compare } from './scenes.mjs'
import { path, load, score } from './metrics.mjs'
const candidate = process.env.SCORE_MODE || 'studio'
const baseline = candidate === 'studio' ? (compare ? 'previous' : 'smooth') : 'studio'
const rows = []
for (const name of Object.keys(cases)) {
  const ref = path(name, 'cpu', 'reference', 7431)
  if (!existsSync(ref)) throw Error('Missing reference ' + ref)
  const target = load(ref)
  for (const backend of ['cpu', 'metal'])
    for (const seed of compare ? [0, 89, 'betweenSeeds'] : [0, 89]) {
      const paired = seed === 'betweenSeeds'
      const files = [baseline, candidate].map((mode) => path(name, backend, mode, paired ? 0 : seed))
      if (backend === 'metal' && !files.some(existsSync)) continue
      const [prior, studio] = files.map((f) =>
        score(target, load(f), paired ? load(f.replace(/-0\.png$/, '-89.png')) : target, name),
      )
      rows.push({ name, backend, seed, [baseline]: prior, [candidate]: studio })
      console.error(
        name,
        backend,
        seed,
        ...(name.startsWith('clock')
          ? ['all', 'edge', 'housing', 'contact', 'dialEdge', 'backdrop']
          : backdrop
            ? ['all', 'edge', 'backdrop', 'contact']
            : ['all', 'edge', 'bright', 'teal', 'gold']
        ).map((k) => (prior[k] ? ((1 - studio[k].rmse / prior[k].rmse) * 100).toFixed(2) : '-')),
      )
    }
}
console.log(JSON.stringify(rows, null, 2))
