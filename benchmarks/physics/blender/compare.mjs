import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { evaluate } from '../../../src/scene.ts'
import { openPhysics } from '../../../src/physics.ts'
import { fixture, measure } from './fixtures.mjs'

const template = JSON.parse(
  readFileSync(new URL('../../../examples/physics.json', import.meta.url), 'utf8'),
)
const cases = [60, 120, 240].flatMap((hz) =>
  ['fall', 'rest', 'bounce', 'roll'].map((name) => fixture(name, hz)),
)
function bullet() {
  const dir = mkdtempSync(join(tmpdir(), 'agentic3d-bullet-'))
  try {
    writeFileSync(join(dir, 'cases.json'), JSON.stringify(cases))
    execFileSync(
      process.env.BLENDER ?? 'blender',
      [
        '--background',
        '--factory-startup',
        '--disable-autoexec',
        '--python-exit-code',
        '1',
        '--python',
        fileURLToPath(new URL('./sample.py', import.meta.url)),
        '--',
        dir,
      ],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    )
    return JSON.parse(readFileSync(join(dir, 'bullet.json'), 'utf8'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
async function trajectory(mode, { parts, hz, mass, gravity, friction, restitution }) {
  const solver =
    mode === 'nativeEntry' ? { backend: 'native', contactTiming: 'entry' } : { backend: mode }
  const bodies = Object.fromEntries(
    Object.entries(parts).map(([key, { shape }]) => [
      key,
      {
        shape,
        type: key === 'ball' ? 'dynamic' : 'fixed',
        friction,
        restitution,
        ...(key === 'ball' ? { mass, ccd: true, velocity: [0, 0, 0] } : {}),
      },
    ]),
  )
  const world = await openPhysics(
    evaluate({
      ...template,
      parts,
      physics: { ...solver, bodies, dt: 1 / hz, substeps: 1, gravity: [0, 0, -gravity] },
    }),
  )
  try {
    return Array.from({ length: hz + 1 }, (_, i) => {
      if (i) world.step()
      const m = world.transforms().ball
      return [m[12], m[14]]
    })
  } finally {
    world.free()
  }
}
const { version, runs } = bullet()
const results = []
for (const [i, c] of cases.entries()) {
  const { name, hz } = c
  const row = { name, hz }
  for (const backend of ['native', 'nativeEntry', 'rapier', 'bullet']) {
    const samples = backend === 'bullet' ? runs[i].samples : await trajectory(backend, c)
    const identical =
      backend === 'bullet' ? runs[i].identical : isDeepStrictEqual(samples, await trajectory(backend, c))
    if (!identical) process.exitCode = 1
    row[backend] = { ...measure(c, samples), identical }
  }
  results.push(row)
}
console.log(
  JSON.stringify(
    { blender: version, platform: process.platform, arch: process.arch, node: process.version, results },
    null,
    2,
  ),
)
