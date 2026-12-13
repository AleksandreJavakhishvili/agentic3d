import { readFileSync } from 'node:fs'
import { execute } from '../src/commands.js'
import { Store } from '../src/store.js'
const store = new Store()
try {
  const path = process.argv[2]
  if (!path) throw Error('Supply a scene JSON path')
  const base = store.get().revision
  const scene = JSON.parse(readFileSync(path, 'utf8'))
  console.log(
    JSON.stringify(await execute(store, 'replace', { base, scene, label: 'Open scene' }), null, 2),
  )
} finally {
  store.close()
}
