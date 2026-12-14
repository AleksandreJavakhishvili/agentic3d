// Feed dyadic fixtures from the exact oracle to the production collision pass.
import { layout, strandContacts } from '../src/physics/strand-contact.ts'
import { readFileSync } from 'node:fs'
const { stride, baseIndex, joint, tip } = layout
const fixtures = JSON.parse(readFileSync(0, 'utf8'))
const results = fixtures.map(({ strands, radius }) => {
  const data = new Float64Array(2 * stride)
  strands.forEach(([root, middle, end], i) => {
    data.set(root, i * stride + baseIndex)
    data.set(middle, i * stride + joint)
    data.set(end, i * stride + tip)
  })
  const contacts = strandContacts(data, radius)
  const residual = contacts.inspect()
  return { detected: contacts.pass(), ...residual }
})
console.log(JSON.stringify(results))
