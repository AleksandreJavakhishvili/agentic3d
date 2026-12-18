import { prepare } from '../catalog/setup.mjs'
import { readFileSync } from 'node:fs'
const seed = JSON.parse(readFileSync(new URL('../../examples/assembly.json', import.meta.url)))
for (const mode of ['prior', 'delivery', 'delivery', 'prior']) console.log(prepare(mode, seed, 'dial'))
