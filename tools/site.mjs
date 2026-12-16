// Build only from checked-in assets and fresh game bundles. Never serve a project store.
import { buildComparisons } from './site-benchmarks.mjs'
import { readFile, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import flight from '../examples/drone.json' with { type: 'json' }
import trip from '../examples/return-trip.json' with { type: 'json' }
import replay from '../examples/replays/return-trip.json' with { type: 'json' }

const out = 'release/site'
const home = await mkdtemp(join(tmpdir(), 'agentic3d-site-'))
process.env.AGENTIC3D_HOME = home
const { evaluate, openStudio } = await import('../src/sdk.js')
const { packageGame } = await import('../src/game.js')
const { droneSchema } = await import('../src/drone/scenario.js')
const studio = openStudio()
try {
  await mkdir(out, { recursive: true })
  await cp('site', out, { recursive: true })
  await buildComparisons(out)
  await writeFile(join(out, '.nojekyll'), '')
  const game = await packageGame(evaluate(trip), 1, replay)
  const drone = await studio.call('package_drone', droneSchema.parse(flight))
  const notices = await Promise.all(
    ['three', 'zod', '@dimforge/rapier3d-compat'].map(
      async (name) => name + '\n' + (await readFile('node_modules/' + name + '/LICENSE', 'utf8')),
    ),
  )
  for (const [name, file] of [
    ['return-trip', game.html],
    ['drone-park', drone.html],
  ]) {
    const html = await readFile(file, 'utf8')
    if (/\/Users\/|\/home\/|[A-Z]:\\Users\\/.test(html)) throw Error('Local path in ' + name)
    const licenses = notices.join('\n').replaceAll('<', '&lt;')
    await writeFile(
      join(out, name + '.html'),
      html.replace(
        '</body>',
        () => '<template id="third-party-notices">' + licenses + '</template></body>',
      ),
    )
  }
} finally {
  studio.close()
  await rm(home, { recursive: true, force: true })
}
