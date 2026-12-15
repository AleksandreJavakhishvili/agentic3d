import { z } from 'zod'
import { id } from './id.js'
import type { Scene } from './types.js'

const sample = z.number().min(0.0001).max(1)
function rectangle(min: number) {
  return z
    .array(z.array(sample).min(min).max(128))
    .min(min)
    .max(128)
    .refine(
      (rows) => rows.every((row) => row.length === rows[0].length),
      'Heightfield rows must have equal lengths',
    )
}
export const heightfield = z.strictObject({
  kind: z.literal('heightfield'),
  heights: rectangle(2).describe(
    'Rectangular grid of fractions of part height above the base. Columns increase along X and rows along Y.',
  ),
  diagonal: z
    .enum(['rising', 'falling'])
    .default('rising')
    .describe('Cell diagonal in XY from low X to high X, rising toward +Y or falling toward -Y.'),
  creaseAngle: z.number().min(0).max(180).optional(),
})
const index = z.int().min(0).max(127)
const length = z.int().min(1).max(128)
const origin = {
  x: index.describe('Zero-based starting column'),
  y: index.describe('Zero-based starting row'),
}
const region = { ...origin, width: length, height: length }
export const heightRead = { name: id, ...region }
const block = z.union([
  z.strictObject({ ...origin, values: rectangle(1) }),
  z.strictObject({ ...region, fill: sample }),
])
type Block = z.output<typeof block>
export const heightEdits = z
  .record(id, z.array(block).min(1).max(128))
  .describe(
    'Heightfield shape ID to ordered sample rectangles. Supply values by row or width, height and fill. Later rectangles win.',
  )

function size(edit: Block) {
  return 'values' in edit ? { width: edit.values[0].length, height: edit.values.length } : edit
}
function grid(scene: Scene, name: string) {
  const shape = scene.shapes?.[name]
  if (shape?.kind !== 'heightfield') throw Error('Expected heightfield shape ' + name)
  return shape.heights
}
type Region = { x: number; y: number; width: number; height: number }
function check(rows: number[][], { x, y, width, height }: Region) {
  if (x + width > rows[0].length || y + height > rows.length)
    throw Error('Height region exceeds ' + rows[0].length + ' by ' + rows.length + ' grid')
}
export function readHeights(scene: Scene, { name, ...region }: Region & { name: string }) {
  const rows = grid(scene, name)
  check(rows, region)
  const { x, y, width, height } = region
  const values = rows.slice(y, y + height).map((row) => row.slice(x, x + width))
  return { name, columns: rows[0].length, rows: rows.length, x, y, values }
}

// Review and application must cover the same cells, including explicit
// writes which restore an earlier value in a sequence of overlapping blocks.
export function* samples(blocks: Block[]) {
  for (const edit of blocks) {
    const { width, height } = size(edit)
    for (let j = 0; j < height; j++)
      for (let i = 0; i < width; i++)
        yield { x: edit.x + i, y: edit.y + j, value: 'fill' in edit ? edit.fill : edit.values[j][i] }
  }
}
export function writeHeights(scene: Scene, name: string, blocks: Block[]) {
  const rows = grid(scene, name)
  for (const block of blocks) check(rows, { ...block, ...size(block) })
  for (const { x, y, value } of samples(blocks)) rows[y][x] = value
}
