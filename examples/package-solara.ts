import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { evaluate } from '../src/scene.js'
import { gamePage } from '../src/game.js'
import demo from './replays/canal-sprint.json' with { type: 'json' }
import { solara } from './solara.js'

const folder = process.argv[2] ?? '../Coupe/Drive'
const frame = evaluate(solara())
const html = await gamePage(frame, 1, demo)
await mkdir(folder, { recursive: true })
await writeFile(join(folder, 'index.html'), html)
await writeFile(join(folder, 'scene.json'), JSON.stringify(frame.scene))
