import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const here = fileURLToPath(new URL('.', import.meta.url))
execFileSync(process.execPath, ['../rover/audit.mjs', 'results.json', 'direct', 'client'], {
  cwd: here,
  stdio: 'inherit',
})
const results = JSON.parse(readFileSync(here + 'results.json'))
for (const [index, trial] of results.entries()) {
  const name = trial.engine + '-' + (index < 2 ? 1 : 2)
  const [first, revised] = ['first', 'revised'].map((stage) => {
    const read = (ext) => {
      const bytes = readFileSync(here + name + '/' + stage + '.' + ext)
      assert.equal(
        createHash('sha256').update(bytes).digest('hex'),
        trial[stage][ext === 'json' ? 'source' : ext],
      )
      return bytes
    }
    read('png')
    return JSON.parse(read('json'))
  })
  const changed = Object.keys(first.parts).filter(
    (k) => first.parts[k].material !== revised.parts[k].material,
  )
  assert.equal(changed.length, 1)
  const [grip] = changed
  assert.match(grip, /grip/i)
  const finish = revised.parts[grip].material
  const added = Object.keys(revised.parts).filter((k) => !(k in first.parts))
  const buttons = added.filter((k) => revised.parts[k].material === finish)
  assert.equal(buttons.length, 2)
  const [a, b] = buttons.map((k) => revised.parts[k].position)
  assert.notEqual(a[0], b[0])
  assert.deepEqual(a.slice(1), b.slice(1))
  // The first direct run also added a dark seat behind each button.
  assert.ok(added.every((k) => buttons.includes(k) || k.endsWith('_button_seat')))
  for (const k of added) {
    const shape = revised.parts[k].asset?.replace(/^shapes\./, '')
    if (shape && !(shape in first.shapes)) delete revised.shapes[shape]
    delete revised.parts[k]
  }
  console.log(name, grip, revised.materials[finish].color, revised.materials[finish].kind)
  delete revised.materials[finish]
  revised.parts[grip].material = first.parts[grip].material
  assert.deepEqual(revised, first)
}
