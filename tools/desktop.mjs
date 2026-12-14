import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { packager } from '@electron/packager'
import { build } from 'vite'

if (process.platform !== 'darwin') throw Error('Build the macOS app on macOS')
const root = resolve(import.meta.dirname, '..')
const home = resolve(process.env.AGENTIC3D_HOME || process.env.EXPLORATIUM_HOME || join(root, '.local'))
const runtime = join(root, 'node_modules/electron/dist')
const electronVersion = (await readFile(join(runtime, 'version'), 'utf8')).trim()
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
await access(join(root, 'dist/index.html'))
const temp = await mkdtemp(join(tmpdir(), 'agentic3d-'))
const dir = join(temp, 'app')
try {
  await mkdir(dir)
  await build({
    root,
    configFile: false,
    publicDir: false,
    define: { 'import.meta.main': 'false' },
    ssr: { noExternal: true },
    build: {
      ssr: join(root, 'src/server.ts'),
      target: 'node24',
      outDir: dir,
      emptyOutDir: true,
      rolldownOptions: { external: ['vite'], output: { entryFileNames: 'server.mjs' } },
    },
  })
  await cp(join(root, 'dist'), join(dir, 'dist'), { recursive: true })
  await cp(join(root, 'desktop/main.mjs'), join(dir, 'main.mjs'))
  await writeFile(join(dir, 'project.json'), JSON.stringify({ home }))
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'agentic3d',
      version,
      type: 'module',
      main: 'main.mjs',
    }),
  )
  // Use only the installed runtime, even when the Electron download cache is empty.
  execFileSync('/usr/bin/ditto', [
    '-c',
    '-k',
    runtime,
    join(temp, `electron-v${electronVersion}-darwin-${process.arch}.zip`),
  ])
  const [out] = await packager({
    dir,
    name: 'Agentic3D',
    appBundleId: 'studio.agentic3d.viewer',
    platform: 'darwin',
    arch: process.arch,
    electronVersion,
    electronZipDir: temp,
    asar: true,
    prune: false,
    overwrite: true,
    out: join(root, 'release'),
  })
  const app = join(out, 'Agentic3D.app')
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app])
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  console.log(app)
} finally {
  await rm(temp, { recursive: true, force: true })
}
