import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

// Use an isolated workspace even if another project is active in the shell.
const workspace = await mkdtemp(join(tmpdir(), 'agentic3d-showcase-'))
process.env.AGENTIC3D_HOME = workspace
const { openStudio } = await import('../src/sdk.js')
const studio = openStudio()
const output = resolve(process.argv[2] ?? 'release/Showcase')
await mkdir(output, { recursive: true })
async function load(name: string) {
  const scene = JSON.parse(await readFile('examples/' + name + '.json', 'utf8'))
  const { revision: base } = await studio.call('inspect', {})
  await studio.call('replace', { base, scene, label: 'Example ' + name })
  await copyFile('examples/' + name + '.json', join(output, name + '.json'))
}
async function save(path: string, file: string) {
  await copyFile(path, join(output, file))
  console.log(file)
}
try {
  for (const [name, title] of [
    ['orchard', 'Moon Orchard'],
    ['crossing', 'Tidal Crossing'],
    ['sunskip', 'Sunskip'],
    ['game', 'Pearl Lagoon'],
    ['game-relay', 'Aurora Relay'],
  ]) {
    await load(name)
    await save((await studio.call('package_game', {})).html, title + '.html')
  }
  await load('modeling')
  await save(
    (await studio.call('render', { width: 1280, height: 960, samples: 144 })).png,
    'Tea set.png',
  )
  await save((await studio.call('export', {})).asset, 'Tea set.glb')
  for (const [name, title, duration] of [
    ['physics', 'Rolling brass', 1],
    ['marble-run', 'Switchback', 3],
    ['animation', 'Copper vane', 4],
  ] as const) {
    await load(name)
    const movie = await studio.call('movie', { duration, width: 640, height: 480, fps: 24, samples: 24 })
    await save(movie.path, title + '.mp4')
  }
} finally {
  studio.close()
  await rm(workspace, { recursive: true, force: true })
}
