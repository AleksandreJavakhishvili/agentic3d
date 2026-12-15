import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { NodeIO } from '@gltf-transform/core'
import { PNG } from 'pngjs'
import { evaluate } from '../../../src/scene.js'
import { glb } from '../../../src/glb.js'

for (const [arm, count] of [
  ['guide', 502],
  ['inline', 728],
] as const) {
  const read = (name: string) => readFileSync(new URL(arm + '/' + name, import.meta.url))
  const frame = evaluate(JSON.parse(read('scene.json').toString()))
  const ids = Object.keys(frame.model.objects)
  assert.equal(ids.length, count)
  const image = PNG.sync.read(read('result.png'))
  assert.deepEqual([image.width, image.height], [1024, 1024])
  const doc = await new NodeIO().readBinary(await glb(frame))
  const nodes = doc
    .getRoot()
    .listNodes()
    .filter((n) => n.getMesh())
  assert.deepEqual(nodes.map((n) => n.getName()).sort(), ids.sort())
  console.log(arm, count, 'mesh nodes verified')
}
