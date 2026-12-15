import { variableBatch } from './rigid-runtime.js'
import type { constraint } from './impulse.js'

type Contact = ReturnType<typeof constraint>
type Batch = ReturnType<typeof variableBatch>
let idle: Batch | undefined

// The packet is borrowed only during synchronous grouping. Nested calls
// from an endpoint reader get a separate workspace.
function partition<Row, Body>(
  rows: Row[],
  endpoints: (row: Row) => Body[],
  flags: ((row: Row) => number) | undefined,
  visit: (order: Float64Array, first: number, end: number, kind: number) => void,
) {
  const n = rows.length
  if (!n) return
  const batch = idle ?? variableBatch('islands_v1')
  idle = undefined
  try {
    const ids = new Map<Body, number>()
    const input = batch.resize(3 * n)
    for (let i = 0; i < n; i++) {
      const bodies = endpoints(rows[i])
      if (bodies.length > 2) throw Error('A constraint row accepts up to two endpoints')
      for (let side = 0; side < 2; side++) {
        let id = 0
        if (side < bodies.length) {
          const body = bodies[side]
          id = ids.get(body) ?? 0
          if (!id) ids.set(body, (id = ids.size + 1))
        }
        input[3 * i + side] = id
      }
      input[3 * i + 2] = flags?.(rows[i]) ?? 0
    }
    const count = batch.run()
    if (count < 1) throw Error('Invalid constraint island packet')
    const order = batch.packet
    let first = 0
    for (let i = 0; i < count; i++) {
      const end = first + order[n + 2 * i]
      visit(order, first, end, order[n + 2 * i + 1])
      first = end
    }
  } finally {
    idle = batch
  }
}

export function contactGroups<Row, Body>(rows: Row[], endpoints: (row: Row) => Body[]) {
  if (rows.length <= 1) return rows.length ? [rows.slice()] : []
  // Preserve identity semantics when a row appears in more than one list.
  const unique = [...new Set(rows)]
  const groups: Row[][] = []
  partition(unique, endpoints, undefined, (order, first, end) => {
    const group: Row[] = []
    for (let i = first; i < end; i++) group.push(unique[order[i]])
    groups.push(group)
  })
  return groups
}

export function jointContacts(
  rows: Contact[],
  linked: (body: object) => boolean,
  driving?: ReadonlySet<object>,
) {
  const independent: Contact[] = [],
    contacts: Contact[] = [],
    refinements: number[] = []
  partition(
    rows,
    ({ normal }) => [normal.a, normal.b].filter((b) => b.invMass),
    ({ normal: { a, b }, sustained }) =>
      (linked(a) || linked(b) ? 1 : 0) |
      (driving?.has(a) || driving?.has(b) ? 2 : 0) |
      (sustained ? 0 : 4),
    (order, first, end, kind) => {
      if (kind === 2) refinements.push(contacts.length, end - first)
      const target = kind === 0 ? independent : contacts
      for (let i = first; i < end; i++) target.push(rows[order[i]])
    },
  )
  return { independent, contacts, refinements }
}
