// From studio: node --import tsx tools/native-product-parity.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AnimationMixer, Box3, LoopOnce, Quaternion, Vector3 } from 'three'
import { evaluate, glb } from '../src/sdk.ts'
import { loadGlb } from './load-verified-glb.mjs'

const cases = [
  ['allegra', {}],
  ['allegra', { exclude: ['shank'], heightMm: 42 }],
  ['allegra', { include: ['face-0', 'face-1', 'face-0-a'], turntableSeconds: 3 }],
  ['carriage', { include: ['payload', 'pointer'], heightMm: 145, turntableSeconds: 5.5 }],
]
const bin = 'native-agent/target/release/agentic3d' + (process.platform === 'win32' ? '.exe' : '')
const home = mkdtempSync(join(tmpdir(), 'native-product-'))
function run(tool, args) {
  return JSON.parse(
    execFileSync(bin, [tool, '-'], {
      input: JSON.stringify(args),
      env: { ...process.env, AGENTIC3D_HOME: home, PATH: '' },
    }),
  )
}

const up = new Vector3(0, 1, 0)
const mm = (v) => v.multiplyScalar(1000)
const display = (v) => v.toArray().map((x) => +x.toFixed(5))
function near(error, limit, label) {
  assert(error <= limit, label + ' error ' + error + ' exceeds ' + limit)
  return error
}

async function measure(asset, names, { heightMm, turntableSeconds }, label) {
  const { scene, animations, cameras } = await loadGlb(asset)
  assert.equal(cameras.length, 0, label + ' cameras')
  const meshes = []
  scene.traverse((node) => {
    assert(!node.isLight, label + ' unexpected light ' + node.name)
    if (node.isMesh) meshes.push(node)
  })
  meshes.sort((a, b) => a.name.localeCompare(b.name))
  assert.deepEqual(meshes.map((m) => m.name).sort(), names, label + ' selection')
  assert.equal(animations.length, turntableSeconds ? 1 : 0, label + ' clips')
  const mixer = new AnimationMixer(scene)
  if (turntableSeconds) {
    near(Math.abs(animations[0].duration - turntableSeconds), 1e-6, label + ' duration')
    const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
  }

  // Use transformed vertices, not accessor extrema or the export receipt.
  const bounds = new Box3().setFromObject(scene, true)
  const size = mm(bounds.getSize(new Vector3()))
  const center = mm(bounds.getCenter(new Vector3())).setY(0)
  if (heightMm) near(Math.abs(size.y - heightMm), 0.001, label + ' height (mm)')
  const rest = meshes.map((mesh) => ({
    position: mm(mesh.getWorldPosition(new Vector3())),
    rotation: mesh.getWorldQuaternion(new Quaternion()).normalize(),
  }))
  const samples = []
  let pivot
  for (const fraction of turntableSeconds ? [0, 0.07, 0.25, 0.38, 0.5, 0.63, 0.75, 0.91, 1] : [0]) {
    const time = fraction * (turntableSeconds ?? 0)
    mixer.setTime(time)
    scene.updateMatrixWorld(true)
    const spin = new Quaternion().setFromAxisAngle(up, 2 * Math.PI * fraction)
    for (const [i, mesh] of meshes.entries()) {
      const at = label + ' ' + mesh.name + ' at ' + time + 's'
      const position = mm(mesh.getWorldPosition(new Vector3()))
      const rotation = mesh.getWorldQuaternion(new Quaternion()).normalize()
      const expected = rest[i].position.clone().sub(center).applyQuaternion(spin).add(center)
      near(position.distanceTo(expected), 0.001, at + ' orbit (mm)')
      near(rotation.angleTo(spin.clone().multiply(rest[i].rotation)), 1e-5, at + ' spin (rad)')
      // Opposite positions reveal the actual axis without assuming a node hierarchy.
      if (fraction === 0.5 && i === 0) {
        pivot = position.clone().add(rest[i].position).multiplyScalar(0.5).setY(0)
        near(pivot.distanceTo(center), 0.001, at + ' pivot (mm)')
      }
      const box = new Box3().setFromObject(mesh, true)
      samples.push({ at, position, rotation, min: mm(box.min), max: mm(box.max) })
    }
  }
  return { size, pivot, samples }
}

try {
  let base = 1
  for (const [example, product] of cases) {
    const scene = JSON.parse(readFileSync('examples/' + example + '.json', 'utf8'))
    const frame = evaluate(scene)
    const names = Object.keys(frame.model.objects)
      .filter((id) => product.include?.includes(id) ?? !product.exclude?.includes(id))
      .sort()
    const label = example + ' ' + JSON.stringify(product)
    const asset = join(home, 'host.glb')
    writeFileSync(asset, await glb(frame, { product }))
    const host = await measure(asset, names, product, label + ' TS')
    console.log(label, names.length, 'meshes, XYZ mm', display(host.size))
    const { revision } = run('replace', { base, label: example, scene })
    base = revision
    const native = run('export_glb', { revision, product })
    const rust = await measure(native.asset, names, product, label + ' Rust')
    let maxMm = rust.size.distanceTo(host.size)
    let maxRad = 0
    if (host.pivot) {
      maxMm = Math.max(maxMm, rust.pivot.distanceTo(host.pivot))
      console.log(
        'Pivot XZ mm',
        display(rust.pivot).filter((_, i) => i !== 1),
      )
    }
    for (const [i, sample] of rust.samples.entries()) {
      const ref = host.samples[i]
      for (const key of ['min', 'max', 'position']) {
        const error = sample[key].distanceTo(ref[key])
        maxMm = Math.max(maxMm, near(error, 0.001, sample.at + ' ' + key + ' (mm)'))
      }
      maxRad = Math.max(maxRad, near(sample.rotation.angleTo(ref.rotation), 1e-5, sample.at + ' (rad)'))
    }
    near(maxMm, 0.001, label + ' dimensions or pivot (mm)')
    console.log('Max difference', maxMm, 'mm,', maxRad, 'rad')
  }
} finally {
  rmSync(home, { recursive: true, force: true })
}
