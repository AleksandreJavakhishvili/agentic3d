// Run on each pair of original and revised deliveries before judging.
import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { usage } from '../../tools/agent-cost.mjs'
import validator from 'gltf-validator'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { Box3, Vector3 } from 'three'
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function inspect(home, stage, ext) {
  const prefix = join(home, stage)
  const source = prefix + '.' + ext
  const row = { source: existsSync(source) ? hash(readFileSync(source)) : null }
  const file = prefix + '.png'
  if (existsSync(file)) {
    const bytes = readFileSync(file)
    const { width, height, data } = PNG.sync.read(bytes)
    row.png = hash(bytes)
    row.size = [width, height]
    row.correctSize = width === 512 && height === 512
    row.nonempty = new Set(data).size > 16
  }
  const glb = prefix + '.glb'
  const shapes = new Map()
  const surfaces = new Map()
  if (existsSync(glb)) {
    const bytes = readFileSync(glb)
    const { issues } = await validator.validateBytes(bytes)
    row.glb = hash(bytes)
    row.errors = issues.numErrors
    row.warnings = issues.numWarnings
    if (!row.errors) {
      const { scene } = await loadGlb(glb, { geometryOnly: true })
      scene.updateMatrixWorld()
      let triangles = 0
      scene.traverse((obj) => {
        if (!obj.isMesh) return
        const { position } = obj.geometry.attributes
        const count = obj.geometry.index?.count ?? position.count
        triangles += count / 3
        // Hash world-space triangle streams independently of node and material names.
        // Changes to vertex order can conservatively report a changed mesh.
        const digest = createHash('sha256')
        const vertex = new Vector3()
        const encoded = Buffer.alloc(24)
        for (let i = 0; i < count; i++) {
          vertex
            .fromBufferAttribute(position, obj.geometry.index?.getX(i) ?? i)
            .applyMatrix4(obj.matrixWorld)
          for (let axis = 0; axis < 3; axis++)
            encoded.writeDoubleLE(vertex.getComponent(axis) || 0, 8 * axis)
          digest.update(encoded)
        }
        const signature = digest.digest('hex')
        surfaces.set(signature, (surfaces.get(signature) ?? 0) + 1)
        const box = new Box3().setFromObject(obj)
        const key = JSON.stringify([box.min, box.max, count])
        shapes.set(key, (shapes.get(key) ?? 0) + 1)
      })
      row.triangles = triangles
      row.meshes = [...shapes.values()].reduce((a, b) => a + b, 0)
    }
  }
  return { row, shapes, surfaces }
}
const args = process.argv.slice(2)
const results = []
while (args.length) {
  const [engine, home, log] = args.splice(0, 3)
  const ext = engine === 'blender' ? 'blend' : 'json'
  const first = await inspect(home, 'first', ext)
  const revised = await inspect(home, 'revised', ext)
  const kept = [...first.shapes].reduce(
    (n, [k, count]) => n + Math.min(count, revised.shapes.get(k) ?? 0),
    0,
  )
  const session = await usage(log, { timing: true, perTurn: true, expectedTurns: 2, reasoning: true })
  const images = [[], []]
  let turn = -1
  for (const line of readFileSync(log, 'utf8').trim().split('\n')) {
    const { type, payload } = JSON.parse(line)
    if (type === 'event_msg' && payload.type === 'task_started') turn++
    if (type === 'response_item' && Array.isArray(payload.output))
      for (const item of payload.output) {
        if (turn >= 0 && item.type === 'input_image')
          images[turn].push(hash(Buffer.from(item.image_url.split(',')[1], 'base64')))
      }
  }
  const stages = [first.row, revised.row]
  for (const [i, row] of stages.entries()) {
    row.imagesSeen = images[i].length
    row.finalSeen = images[i].includes(row.png)
    row.onTime = session.turnMs[i] <= [240000, 120000][i]
  }
  results.push({
    engine,
    ...session,
    retainedBoundsAndCounts: kept,
    retainedTriangleStreams: [...first.surfaces].reduce(
      (n, [k, count]) => n + Math.min(count, revised.surfaces.get(k) ?? 0),
      0,
    ),
    first: first.row,
    revised: revised.row,
  })
}
console.log(JSON.stringify(results, null, 2))
