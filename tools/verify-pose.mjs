import assert from 'node:assert/strict'
import { Matrix4 } from 'three'
import { evaluate } from '../src/scene.ts'
const root = new Matrix4().makeRotationX(-Math.PI / 2).scale({ x: 0.001, y: 0.001, z: 0.001 })
export function verifyPose(gltf, scene, t) {
  let worst = 0
  gltf.scene.updateMatrixWorld(true)
  for (const [name, object] of Object.entries(evaluate(scene).model.objects)) {
    const expected = root.clone().multiply(new Matrix4().fromArray(object.matrix))
    const actual = gltf.scene.getObjectByName(name).matrixWorld
    const err = Math.max(...actual.elements.map((x, i) => Math.abs(x - expected.elements[i])))
    assert(err < 0.00001, name + ' at ' + t + ' error ' + err)
    worst = Math.max(worst, err)
  }
  return worst
}
