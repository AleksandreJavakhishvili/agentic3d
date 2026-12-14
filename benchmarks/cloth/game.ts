import { copyFile, writeFile } from 'node:fs/promises'
import { skyChimes } from '../../examples/sky-chimes.js'
import nativeDemo from '../../examples/replays/sky-chimes-native.json' with { type: 'json' }
import rapierDemo from '../../examples/replays/sky-chimes.json' with { type: 'json' }
import { evaluate } from '../../src/scene.js'
import { packageGame } from '../../src/game.js'
import { replay } from '../../src/game/session.js'
import { makeMovie } from '../../src/movie.js'

const native = process.argv.includes('--native')
const scene = skyChimes()
if (native) scene.physics!.backend = 'native'
const demo = native ? nativeDemo : rapierDemo
const frame = evaluate(scene)
const result = await replay(frame, demo.inputs)
console.log(result.status, result.ticks, result.score)
if (!result.won) throw Error('Replay did not win')
const stem = native ? '../Native Sky Chimes' : '../Sky Chimes'
await writeFile(stem + '.json', JSON.stringify(frame.scene, null, 2) + '\n')
const { html } = await packageGame(frame, 1, demo)
await copyFile(html, stem + '.html')
if (process.argv.includes('--movie')) {
  const { path } = await makeMovie(frame.scene, 1, {
    replay: demo,
    width: 720,
    height: 540,
    fps: 30,
    samples: 24,
    toneMapping: 'filmic',
    sampler: 'progressive',
    denoise: true,
  })
  await copyFile(path, stem + '.mp4')
}
