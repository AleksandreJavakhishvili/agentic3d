import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Box3, Vector3 } from 'three'
import { auditSessions } from '../audit-sessions.mjs'

let initial
await auditSessions({
  first: 4,
  deliver: { width: 384, height: 384, samples: 16, sampler: 'paired', denoise: 'studio' },
  limits: { calls: 10, firstMs: 240000, nextMs: 120000 },
  verify({ row, saved, dir, model, revision, index }) {
    const revised = revision === 5
    if (!revised) initial = structuredClone(saved)
    else {
      assert.notEqual(initial.materials.shell.color, '#932d47')
      initial.materials.shell.color = '#932d47'
      for (const hand of ['hour', 'minute'])
        for (const key of ['rotation', 'position']) initial.parts[hand][key] = saved.parts[hand][key]
      assert.deepEqual(saved, initial)
    }
    model.scene.updateMatrixWorld(true)
    const center = (id) =>
      new Box3().setFromObject(model.scene.getObjectByName(id), true).getCenter(new Vector3())
    const pivot = center(saved.parts.cap ? 'cap' : 'hub')
    const angles = {}
    for (const hand of ['hour', 'minute']) {
      const delta = center(hand).sub(pivot)
      const angle = ((Math.atan2(delta.x, delta.y) * 180) / Math.PI + 360) % 360
      const expected = hand === 'hour' ? (revised ? 250 : 305) : revised ? 120 : 60
      assert.ok(Math.abs(angle - expected) < 0.1, hand + ' direction ' + angle)
      angles[hand] = +angle.toFixed(3)
    }
    ;(row.directions ??= []).push(angles)
    const folder = new URL('./run-' + index + '/', import.meta.url)
    mkdirSync(folder, { recursive: true })
    for (const [file, ext] of [
      ['scene.json', 'json'],
      ['render.png', 'png'],
    ])
      copyFileSync(join(dir, file), new URL((revised ? 'revised' : 'first') + '.' + ext, folder))
  },
})
