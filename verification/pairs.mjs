// Feed dyadic fixtures from the exact oracle to the production collision pass.
import { layout, strandContacts } from '../src/physics/strand-contact.ts'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const { stride, baseIndex, joint, tip } = layout
const fixtures = JSON.parse(readFileSync(0, 'utf8'))
const results = fixtures.map(({ strands, radii }) => {
  const data = new Float64Array(2 * stride)
  strands.forEach(([root, middle, end], i) => {
    data.set(root, i * stride + baseIndex)
    data.set(middle, i * stride + joint)
    data.set(end, i * stride + tip)
  })
  const grouped = radii[0] !== radii[1]
  const contacts = strandContacts(
    (grouped ? radii : [radii[0]]).map((radius, i) => ({
      name: String(i),
      data: grouped ? data.subarray(i * stride, (i + 1) * stride) : data,
      radius,
      selfCollision: !grouped,
      iterations: 1,
    })),
  )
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
