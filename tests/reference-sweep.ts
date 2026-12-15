import type { Vector3 } from 'three'

type Collider = { enabled: boolean; position: Vector3; bound: number }

// Rows use fixed-first indices to preserve constraint ordering. Rebuild at
// every correction pass, including within a CCD substep. Bounding spheres
// are conservative for every orientation and match the direct distance test.
export function makeSweep(fixed: Collider[], moving: Collider[]) {
  if (moving.length < 16 || moving.length + fixed.length < 64) return
  const offset = fixed.length
  const entries = [...fixed, ...moving].map((body, index) => ({ body, index, min: 0, max: 0 }))
  const rows = moving.map(() => [] as number[])
  const order = (a: number, b: number) => a - b
  return () => {
    let loX = Infinity,
      loY = Infinity,
      loZ = Infinity,
      hiX = -Infinity,
      hiY = -Infinity,
      hiZ = -Infinity
    for (const { body } of entries) {
      if (!body.enabled) continue
      const { x, y, z } = body.position
      loX = Math.min(loX, x)
      hiX = Math.max(hiX, x)
      loY = Math.min(loY, y)
      hiY = Math.max(hiY, y)
      loZ = Math.min(loZ, z)
      hiZ = Math.max(hiZ, z)
    }
    const axis = hiX - loX >= Math.max(hiY - loY, hiZ - loZ) ? 'x' : hiY - loY >= hiZ - loZ ? 'y' : 'z'
    for (const entry of entries) {
      const b = entry.body,
        center = b.position[axis]
      entry.min = b.enabled ? center - b.bound - 2e-8 : Infinity
      entry.max = center + b.bound + 2e-8
    }
    entries.sort((a, b) => a.min - b.min)
    for (const row of rows) row.length = 0
    let candidates = 0
    for (let i = 0; i < entries.length; i++) {
      const a = entries[i]
      if (!a.body.enabled) break
      for (let j = i + 1; j < entries.length; j++) {
        const b = entries[j]
        if (b.min > a.max) break
        const low = Math.min(a.index, b.index),
          high = Math.max(a.index, b.index)
        if (high < offset) continue
        const p = a.body.position,
          q = b.body.position,
          r = a.body.bound + b.body.bound + 2e-8
        if (Math.abs(p.x - q.x) > r || Math.abs(p.y - q.y) > r || Math.abs(p.z - q.z) > r) continue
        // Bound scratch storage in dense scenes and use direct iteration.
        if (++candidates > moving.length * 32) return
        if (low < offset) rows[high - offset].push(low)
        else rows[low - offset].push(high)
      }
    }
    for (const row of rows) if (row.length > 1) row.sort(order)
    return rows
  }
}
