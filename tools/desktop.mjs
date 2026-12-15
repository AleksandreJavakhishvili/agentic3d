import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { packager } from '@electron/packager'
import { build } from 'vite'

const { platform, arch } = process
const binary = {
  darwin: 'Electron.app/Contents/MacOS/Electron',
  win32: 'electron.exe',
  linux: 'electron',
}[platform]
if (!binary) throw Error(`Unsupported desktop platform: ${platform}`)
const root = resolve(import.meta.dirname, '..')
const home = resolve(process.env.AGENTIC3D_HOME || process.env.EXPLORATIUM_HOME || join(root, '.local'))
const runtime = join(root, 'node_modules/electron/dist')
await access(join(runtime, binary))
const electronVersion = (await readFile(join(runtime, 'version'), 'utf8')).trim()
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const game = process.argv[2] === '--game'
const name = game ? 'Agentic3D Game' : 'Agentic3D'
if (!game) await access(join(root, 'dist/index.html'))
const temp = await mkdtemp(join(tmpdir(), 'agentic3d-'))
const dir = join(temp, 'app')
try {
  await mkdir(dir)
  if (game) {
    const { evaluate } = await import('../src/sdk.ts')
    const { gamePage } = await import('../src/game.ts')
    const [scene, demo] = process.argv.slice(3)
    if (!scene) throw Error('Expected scene.json [replay.json]')
    const json = async (path) => JSON.parse(await readFile(path, 'utf8'))
    const frame = evaluate(await json(scene))
    const page = await gamePage(frame, 1, demo ? await json(demo) : undefined, true)
    await writeFile(join(dir, 'index.html'), page)
    await writeFile(join(dir, 'frame.json'), JSON.stringify(frame))
    await cp(join(root, 'desktop/game-preload.cjs'), join(dir, 'game-preload.cjs'))
  }
  await build({
    root,
    configFile: false,
    publicDir: false,
    define: { 'import.meta.main': 'false' },
    ssr: { noExternal: true },
    build: {
      ssr: join(root, game ? 'src/game/desktop-host.ts' : 'src/server.ts'),
      target: 'node24',
      outDir: dir,
      emptyOutDir: false,
      rolldownOptions: { external: ['vite'], output: { entryFileNames: 'server.mjs' } },
    },
  })
  if (!game) await cp(join(root, 'dist'), join(dir, 'dist'), { recursive: true })
  await cp(join(root, game ? 'desktop/game-main.mjs' : 'desktop/main.mjs'), join(dir, 'main.mjs'))
  if (!game) await writeFile(join(dir, 'project.json'), JSON.stringify({ home }))
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({
      name: game ? 'agentic3d-game' : 'agentic3d',
      version,
      type: 'module',
      main: 'main.mjs',
    }),
  )
  const zip = join(temp, `electron-v${electronVersion}-${platform}-${arch}.zip`)
  const afterExtract = []
  if (platform === 'darwin') {
    execFileSync('/usr/bin/ditto', ['-c', '-k', runtime, zip])
  } else {
    // Packager requires a ZIP for offline builds. Supply an empty ZIP (just the
    // end-of-central-directory record), then stage the installed runtime directly.
    const emptyZip = Buffer.alloc(22)
    emptyZip.writeUInt32LE(0x06054b50)
    await writeFile(zip, emptyZip)
    afterExtract.push(({ buildPath }) =>
      cp(runtime, buildPath, { recursive: true, verbatimSymlinks: true }),
    )
  }
  const [out] = await packager({
    dir,
    name,
    appBundleId: game ? 'studio.agentic3d.game' : 'studio.agentic3d.viewer',
    platform,
    arch,
    afterExtract,
    electronVersion,
    electronZipDir: temp,
    asar: true,
    extraResource: [join(root, 'portable/target/release/agentic3d_rigid.node')],
    prune: false,
    overwrite: true,
    out: game && process.argv[5] ? resolve(process.argv[5]) : join(root, 'release'),
  })
  if (platform === 'darwin') {
    const app = join(out, name + '.app')
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app])
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    console.log(app)
  } else {
    console.log(join(out, platform === 'win32' ? name + '.exe' : name))
  }
} finally {
  await rm(temp, { recursive: true, force: true })
}
