import { z } from 'zod'
import { id } from '../id.js'
import { expandedPhysics } from '../game/prefabs.js'
import type { Scene } from '../types.js'
import type { ContactSample } from './impact-audit.js'
import { restitutionCurve, restitutionValue } from './restitution.js'
import type { literals } from './lean-values.js'

const properties = z.strictObject({
  friction: z.number().nonnegative(),
  restitution: restitutionValue,
  restitutionCurve: restitutionCurve.optional(),
})
export const contactMaterials = z.record(id, properties)
export type ContactMaterials = z.output<typeof contactMaterials>

function names(samples: ContactSample[]) {
  return new Set(samples.flatMap((s) => s.pair))
}

export function captureMaterials(scene: Scene, samples: ContactSample[], requested?: boolean) {
  if (!samples.length) return
  const bodies = expandedPhysics(scene)?.bodies
  const selected = names(samples)
  const members = new Map(
    Object.values(bodies ?? {}).flatMap((b) =>
      Object.keys(b.compound ?? {}).map((name) => [name, b] as const),
    ),
  )
  const material = (name: string) => bodies?.[name] ?? members.get(name)
  if (!requested && ![...selected].some((name) => material(name)?.restitutionCurve)) return
  const materials: ContactMaterials = {}
  for (const name of selected) {
    const body = material(name)
    if (!body) throw Error('Missing contact body ' + name)
    const { friction, restitution, restitutionCurve } = body
    materials[name] = { friction, restitution, restitutionCurve }
  }
  return materials
}

export function validateMaterials(samples: ContactSample[], materials: ContactMaterials) {
  const expected = names(samples)
  if (
    expected.size !== Object.keys(materials).length ||
    [...expected].some((name) => !Object.hasOwn(materials, name))
  )
    throw Error('Expected exactly the materials of the recorded contact bodies')
}

type Properties = z.output<typeof properties>
export function materialValues(p: Properties) {
  return [
    p.friction,
    p.restitution,
    ...(p.restitutionCurve ?? []).flatMap((k) => [k.speedMmS, k.restitution]),
  ]
}
export function materialLiteral(p: Properties, literal: ReturnType<typeof literals>['literal']) {
  const points = (p.restitutionCurve ?? []).map(
    (k) => `(${literal(k.speedMmS)},${literal(k.restitution)})`,
  )
  return `⟨${literal(p.friction)},${literal(p.restitution)},[${points.join(',')}]⟩`
}
