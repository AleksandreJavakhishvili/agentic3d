import { validate, type Sampling } from '../portable/optics.js'
import { Ray, Vector3 } from 'three'
import { triangleTree } from '../triangle-tree.js'
import type { Geometry } from '../types.js'

export function referenceTrace(geometry: Geometry, { size, ior }: Sampling) {
  validate(geometry, { size, ior })
  const tree = triangleTree(geometry)
  const center = tree.bounds.getCenter(new Vector3())
  const extent = tree.bounds.getSize(new Vector3())
  const span = Math.max(extent.x, extent.y) * 1.05
  if (!(span > 0)) throw new Error('Cut has no face-up area')
  const epsilon = span * 1e-9
  const ray = new Ray()
  const normal = new Vector3()

  function trace(x: number, y: number): number {
    ray.origin.set(x, y, tree.bounds.max.z + span)
    const d = ray.direction.set(0, 0, -1)
    // One transmission on entry, then allow up to 32 internal facet encounters.
    for (let bounce = 0; bounce <= 32; bounce++) {
      const facet = tree.hit(ray, epsilon)
      if (!facet) return bounce === 0 ? 0 : 3
      ray.recast(facet.distance)
      normal.copy(facet.normal)
      if (d.dot(normal) > 0) normal.negate()
      const cosine = -d.dot(normal)
      const eta = bounce === 0 ? 1 / ior : ior
      const k = 1 - eta * eta * (1 - cosine * cosine)
      if (k < 0) {
        d.reflect(normal)
        continue
      }
      // Snell's law. Classify by the hemisphere reached by the transmitted ray.
      d.multiplyScalar(eta)
        .addScaledVector(normal, eta * cosine - Math.sqrt(k))
        .normalize()
      if (bounce > 0) return d.z > 0 ? 1 : 2
    }
    return 3
  }

  const pixels = new Uint8Array(size * size)
  for (let row = 0; row < size; row++)
    for (let col = 0; col < size; col++)
      pixels[row * size + col] = trace(
        center.x + ((col + 0.5) / size - 0.5) * span,
        center.y + (0.5 - (row + 0.5) / size) * span,
      )
  return pixels
}
