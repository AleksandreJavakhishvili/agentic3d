import { qualified } from './fixture.mjs'
import { prepare } from '../catalog/setup.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const read = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url)))
for (const mode of ['prior', 'delivery', 'delivery', 'prior']) {
  const dir = prepare(mode, read('../../examples/assembly.json'), 'paths')
  writeFileSync(join(dir, 'draft.json'), JSON.stringify(qualified))
  console.log(dir)
}
