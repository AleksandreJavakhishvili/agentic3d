import { prepare } from '../catalog/setup.mjs'
import { readFileSync } from 'node:fs'
const scene = JSON.parse(readFileSync(new URL('../rover/agentic3d-2/first.json', import.meta.url)))
for (const mode of ['prior', 'delivery', 'delivery', 'prior']) console.log(prepare(mode, scene, 'trim'))
