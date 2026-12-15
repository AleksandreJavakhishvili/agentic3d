import type { Body } from './native.js'

// Both continuous and discrete passes use directed owner pairs in fixed-first order.
export function collisionOwners(bodies: Body[], excluded?: ReadonlyMap<string, ReadonlySet<string>>) {
  const n = bodies.length
  const owners = new Map<string, number>()
  for (const body of bodies)
    if (!owners.has(body.instance.owner)) owners.set(body.instance.owner, owners.size)
  const links: number[] = []
  excluded?.forEach((others, owner) => {
    const i = owners.get(owner)
    if (i === undefined) return
    for (const other of others) {
      const j = owners.get(other)
      if (j !== undefined) links.push(i * n + j)
    }
  })
  links.sort((a, b) => a - b)
  return { owners, links }
}
