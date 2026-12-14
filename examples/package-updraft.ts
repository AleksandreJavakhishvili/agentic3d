import { copyFile, writeFile } from 'node:fs/promises'
import { packageGame } from '../src/game.js'
import { replay } from '../src/game/session.js'
import { demo, updraft } from './updraft.js'
const frame = updraft()
const { html } = await packageGame(frame, 0, demo)
await copyFile(html, '../Updraft.html')
await writeFile('../Updraft.json', JSON.stringify(frame.scene))
await writeFile('../Updraft replay.json', JSON.stringify(demo))
const { status, ticks, score } = await replay(frame, demo.inputs)
console.log({ status, ticks, score })
