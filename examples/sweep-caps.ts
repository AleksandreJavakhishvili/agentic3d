// Compare identical bent stock with square-cut and rounded ends.
import { compose } from '../src/compose.js'
import { mkdir } from 'node:fs/promises'

const { mat, bandedTube, box, light, save } = compose('Handle ends')
const ink = mat('ink', '#163543', 0.32)
const brass = mat('brass', '#eba756', 0.24, 'metal')
const paper = mat('paper', '#e8e0d2')
box(paper, [0, 0, -0.5], [80, 80, 1], 0)
for (const x of [-1.65, 1.65]) {
  bandedTube(
    [ink, brass, ink, ink, ink, ink, brass, ink],
    [
      [x - 0.8, -2, 0.42],
      [x - 0.8, -1.5, 0.42],
      [x - 0.8, -1.3, 0.42],
      [x - 0.8, 1.3, 0.42],
      [x, 2.1, 0.42],
      [x + 0.8, 1.3, 0.42],
      [x + 0.8, -1.3, 0.42],
      [x + 0.8, -1.5, 0.42],
      [x + 0.8, -2, 0.42],
    ],
    0.42,
    x < 0 ? ['flat', 'flat'] : ['round', 'round'],
  )
}
light([-4, -4, 7], 5, 550)
light([5, 4, 6], 3, 320, '#ffeddb')
const dir = '../Handle ends'
await mkdir(dir, { recursive: true })
await save([1, -10, 12], [0, 0, 0.42], 7.1, { autoExposure: true }, dir)
