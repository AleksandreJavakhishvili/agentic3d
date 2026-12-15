import { meshContact } from './mesh-contact.js'
import { sphereContact } from './sphere-contact.js'
import { cylinderPair } from './cylinder-pair.js'
import { boxContact } from './box-contact.js'
import { boxCylinder } from './box-cylinder.js'
import type { Manifold } from './contact.js'
import type { Body } from './native.js'

export type ContactBody = Pick<
  Body,
  'position' | 'orientation' | 'inverse' | 'radius' | 'cylinder' | 'bound' | 'velocity' | 'spin'
> & {
  instance: Pick<Body['instance'], 'half' | 'contactMesh'> & {
    config: Pick<Body['instance']['config'], 'shape'>
  }
}

export function contact(
  a: ContactBody,
  b: ContactBody,
  includePoints = true,
  supportGap = 0,
): Manifold | undefined {
  if (b.instance.contactMesh) return meshContact(a, b)
  if (a.instance.contactMesh) {
    const hit = meshContact(b, a)
    if (hit) hit.n.negate()
    return hit
  }
  if (a.radius || b.radius) {
    const [sphere, other] = a.radius ? [a, b] : [b, a]
    const c = sphereContact(sphere.position, sphere.radius, other)
    if (!c) return
    const point = sphere.position.clone().addScaledVector(c.n, -sphere.radius)
    return { n: a.radius ? c.n : c.n.negate(), overlap: c.overlap, points: [point] }
  }
  if (!a.cylinder) return b.cylinder ? boxCylinder(a, b) : boxContact(a, b, includePoints, supportGap)
  if (b.cylinder) return cylinderPair(a, b)
  const hit = boxCylinder(b, a)
  if (hit) hit.n.negate()
  return hit
}
