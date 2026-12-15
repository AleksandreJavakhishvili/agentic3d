// Run with node --import tsx examples/orbit-budget.ts [output-directory]
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import orbit from './orbit-arcade.json' with { type: 'json' }
import replay from './replays/orbit-arcade.json' with { type: 'json' }

const output = process.argv[2] ?? 'orbit-budget'
await mkdir(output, { recursive: true })
const home = await mkdtemp(join(tmpdir(), 'orbit-budget-'))
process.env.AGENTIC3D_HOME = home
try {
  const { openStudio, sceneSchema } = await import('../src/sdk.js')
  const studio = openStudio()
  try {
    const scene = sceneSchema.parse(orbit)
    const { revision } = await studio.call('replace', { base: 1, label: 'Orbit Arcade', scene })
    const options = { revision, replay, stride: 12, renderBudget: { calls: 40 } }
    const original = await studio.call('audit_game', options)
    const batched = await studio.call('audit_game', {
      ...options,
      changes: { game: { ...scene.game!, instancing: true } },
    })
    for (const [name, result] of Object.entries({ original, batched })) {
      const audit = result.audit!
      const path = join(output, 'orbit-' + name + '.html')
      await copyFile(result.review, path)
      console.log(
        JSON.stringify({ path, passed: audit.passed, samples: audit.samples, ...audit.render }),
      )
    }
    const a = original.audit!,
      b = batched.audit!
    assert.deepEqual(
      [a.finalTick, a.finalStatus, a.finalScore, a.objects],
      [b.finalTick, b.finalStatus, b.finalScore, b.objects],
    )
    assert.equal((await studio.call('inspect', {})).revision, revision)
  } finally {
    studio.close()
  }
} finally {
  await rm(home, { recursive: true, force: true })
}
