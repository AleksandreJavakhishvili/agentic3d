import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { checkRevision } from '../check-revision.mjs'
import { pairedPlayer } from '../../paired-player.mjs'
const file = (s) => fileURLToPath(new URL(s, import.meta.url))
const results = {}
const labels = ['Agentic3D', 'Blender']
const data = []
for (const name of [...labels, 'Integrated']) {
  const path = file(name === 'Integrated' ? 'integrated.glb' : name.toLowerCase() + '/result.glb')
  results[name] = await checkRevision(path, 0.7)
  const bytes = readFileSync(path)
  if (name !== 'Integrated') data.push(bytes.toString('base64'))
}
writeFileSync(file('scores.json'), JSON.stringify(results, null, 2) + '\n')
if (!process.argv.includes('--no-movie'))
  await pairedPlayer({
    data,
    labels,
    still: 36,
    preview: file('preview.png'),
    movie: file('playback.mp4'),
  })
