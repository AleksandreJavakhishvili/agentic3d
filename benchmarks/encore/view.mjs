import { pairedPlayer } from '../paired-player.mjs'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const edit = process.argv.includes('--edit') ? '-edit' : ''
import { file as url, repeat } from './study.mjs'
const file = (s) => fileURLToPath(url(s))
const labels = ['Agentic3D', 'Blender']
const reframe = process.argv.includes('--reframe')
let cameraX
if (reframe) {
  const scores = JSON.parse(readFileSync(file('scores.json')))
  const views = Object.values(scores).map((s) => s.audit.results.filter((r) => r.projection))
  const candidates = views[0].map((r, i) => ({
    x: r.projection.view[0],
    minimum: Math.min(...views.map((v) => v[i].minProjectedMm)),
  }))
  cameraX = candidates.sort((a, b) => b.minimum - a.minimum)[0].x
}
const suffix = edit + (reframe ? '-reframed' : '')
await pairedPlayer({
  cameraX,
  fit: reframe,
  still: reframe ? 15 : 12,
  labels,
  data: labels.map((label) => readFileSync(file(label.toLowerCase() + edit + '/result.glb'), 'base64')),
  half: repeat ? 0.17 : 0.139,
  center: 0.107,
  preview: file('preview' + suffix + '.png'),
  movie: file('playback' + suffix + '.mp4'),
})
