// Feed dyadic fixtures from the exact oracle to the production collision pass.
import { layout, strandContacts } from '../src/physics/strand-contact.ts'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const { stride, baseIndex, joint, tip } = layout
const fixtures = JSON.parse(readFileSync(0, 'utf8'))
const results = fixtures.map(({ strands, radii, end, masses }) => {
  const data = new Float64Array(2 * stride)
  strands.forEach(([root, middle, end], i) => {
    data.set(root, i * stride + baseIndex)
    data.set(middle, i * stride + joint)
    data.set(end, i * stride + tip)
  })
  const velocity = new Float64Array(12)
  const grouped = !!masses || radii[0] !== radii[1]
  const contacts = strandContacts(
    (grouped ? radii : [radii[0]]).map((radius, i) => ({
      name: String(i),
      data: grouped ? data.subarray(i * stride, (i + 1) * stride) : data,
      velocity: grouped ? velocity.subarray(6 * i, 6 * i + 6) : velocity,
      radius,
      relativeMass: masses?.[i],
      selfCollision: !grouped,
      iterations: 1,
      ccd: end !== undefined,
    })),
  )
  if (end !== undefined) {
    assert.equal(contacts.summary(0).overlappingLinks, 0)
    velocity[2] = velocity[5] = end - data[joint + 2]
    contacts.captureStart()
    for (const index of [baseIndex, joint, tip]) data[index + 2] = end
    contacts.solve(() => {})
    return { ...contacts.summary(0), velocity: Array.from(velocity) }
  }
  const residual = contacts.summary(0)
  if (grouped) {
    const other = contacts.summary(1)
    assert.equal(other.overlappingLinks, residual.overlappingLinks)
    assert.equal(other.maxSquaredDeficitMm2, residual.maxSquaredDeficitMm2)
    const w = residual.worstOverlap
    if (w) {
      assert.equal(w.secondLayer, '1')
      assert.equal(other.worstOverlap.secondLayer, '0')
      // The oracle numbers links across the whole fixture.
      w.secondLink += 2
    }
  }
  let detected = false
  contacts.solve(() => {
    detected = true
  })
  return { detected, ...residual }
})
console.log(JSON.stringify(results))
