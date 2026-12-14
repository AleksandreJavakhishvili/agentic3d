import { validate, type Sampling } from '../portable/optics.js'
import { Box3, Ray, Triangle, Vector3 } from 'three'
import type { Geometry } from '../types.js'

type Facet = { triangle: Triangle; normal: Vector3; center: Vector3 }
type Node = { bounds: Box3 } & ({ facets: Facet[] } | { left: Node; right: Node })

// Split once per cut so repeated internal reflections only visit nearby triangles.
function buildTree(facets: Facet[]): Node {
  const bounds = new Box3()
  for (const {
    triangle: { a, b, c },
  } of facets) {
    bounds.expandByPoint(a).expandByPoint(b).expandByPoint(c)
  }
  if (facets.length <= 6) return { bounds, facets }
  const { x, y, z } = bounds.getSize(new Vector3())
  const axis = x >= y && x >= z ? 'x' : y >= z ? 'y' : 'z'
  facets.sort((a, b) => a.center[axis] - b.center[axis])
  const mid = facets.length >> 1
  return { bounds, left: buildTree(facets.slice(0, mid)), right: buildTree(facets.slice(mid)) }
}

export function referenceTrace(geometry: Geometry, { size, ior }: Sampling) {
  validate(geometry, { size, ior })
  const { positions, indices } = geometry
  const vertex = (i: number) => new Vector3().fromArray(positions, indices[i] * 3)
  const facets: Facet[] = []
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = new Triangle(vertex(i), vertex(i + 1), vertex(i + 2))
    const normal = triangle.getNormal(new Vector3())
    if (normal.lengthSq() > 0)
      facets.push({ triangle, normal, center: triangle.getMidpoint(new Vector3()) })
  }
  const tree = buildTree(facets)
  const center = tree.bounds.getCenter(new Vector3())
  const extent = tree.bounds.getSize(new Vector3())
  const span = Math.max(extent.x, extent.y) * 1.05
  if (!(span > 0)) throw new Error('Cut has no face-up area')
  const epsilon = span * 1e-9
  const ray = new Ray()
  const point = new Vector3(),
    normal = new Vector3()
  let nearest: Facet | undefined
  let distance: number

  function visit(node: Node) {
    if (!ray.intersectBox(node.bounds, point)) return
    if ('facets' in node) {
      for (const facet of node.facets) {
        const { a, b, c } = facet.triangle
        if (!ray.intersectTriangle(a, b, c, false, point)) continue
        const t = point.distanceTo(ray.origin)
        if (t > epsilon && t < distance) {
          nearest = facet
          distance = t
        }
      }
    } else {
      visit(node.left)
      visit(node.right)
    }
  }

  function hit(): Facet | undefined {
    nearest = undefined
    distance = Infinity
    visit(tree)
    return nearest
  }

  function trace(x: number, y: number): number {
    ray.origin.set(x, y, tree.bounds.max.z + span)
    const d = ray.direction.set(0, 0, -1)
    // One transmission on entry, then allow up to 32 internal facet encounters.
    for (let bounce = 0; bounce <= 32; bounce++) {
      const facet = hit()
      if (!facet) return bounce === 0 ? 0 : 3
      ray.recast(distance)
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
