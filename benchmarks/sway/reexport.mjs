// Re-evaluate the original agent project using the current exporter.
import { readFileSync, writeFileSync } from 'node:fs'
import { evaluate, glb } from '../../src/sdk.js'
import { score } from './score.mjs'
const file = (path) => new URL(path, import.meta.url)
const scene = JSON.parse(readFileSync(file('agentic3d/result.json')))
const path = file('current.glb')
writeFileSync(path, await glb(evaluate(scene), { motion: { fps: 24 }, shot: false }))
const result = await score(path)
console.log(result)
writeFileSync(file('current.json'), JSON.stringify(result, null, 2) + '\n')
