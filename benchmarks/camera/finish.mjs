// Compare exported base factors, independent of display lighting and labels.
import { meshStreams } from '../mesh-streams.mjs'
import { join } from 'node:path'
import { Vector3 } from 'three'
import assert from 'node:assert/strict'

const finish = ({ color, metal, roughness }) => JSON.stringify([color, metal, roughness])
const gold = ({ color: [r, g, b], metal }) => r > g && g > b && metal > 0.5
const center = (mesh) => mesh.box.getCenter(new Vector3())
for (const home of process.argv.slice(2)) {
  const first = await meshStreams(join(home, 'first.glb'), { canonical: true })
  const rest = await meshStreams(join(home, 'revised.glb'), { canonical: true })
  const changed = []
  for (const original of first) {
    const same = (mesh) => mesh.signature === original.signature
    let i = rest.findIndex((mesh) => same(mesh) && finish(mesh) === finish(original))
    if (i === -1) {
      i = rest.findIndex(same)
      assert.ok(i >= 0, 'Missing geometry ' + original.name)
      changed.push([original, rest[i]])
    }
    rest.splice(i, 1)
  }
  console.log(
    'Finish changes',
    changed.map(([a, b]) => [a.name, b.name]),
    'added',
    rest.map((m) => m.name),
  )
  assert.equal(rest.length, 2)
  assert.equal(changed.length, 1)
  const [[before, after]] = changed
  assert.ok(before.color[2] > before.color[0] && gold(after))
  assert.ok(rest.every((m) => finish(m) === finish(after)))
  const delta = center(rest[0]).sub(center(rest[1]))
  assert.ok(Math.abs(delta.y) > 1e-6 && Math.hypot(delta.x, delta.z) < 1e-6, 'Expected a vertical pair')
}
