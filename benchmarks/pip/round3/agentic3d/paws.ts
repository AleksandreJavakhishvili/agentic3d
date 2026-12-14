// Separate art-direction pass. The one-shot source and PNG stay untouched.
import { openStudio } from '../../../../src/sdk.js'
import { readFileSync, copyFileSync } from 'node:fs'
const load = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'))
const scene = load('scene.json')
const { changes } = load('lighting.json')
const { settings } = load('report.json')
const output = new URL('../../../../../', import.meta.url)
const studio = openStudio()
try {
  const { revision } = await studio.call('replace', {
    base: (await studio.call('inspect', {})).revision,
    label: 'Original',
    scene,
  })
  const first = await studio.call('render', { ...settings, revision, changes, label: 'Original paws' })
  const parts = scene.parts
  scene.materials.velvet = { kind: 'matte', color: '#3C2227', roughness: 0.34 }
  function oval(
    name: string,
    position: number[],
    dimensions: number[],
    rotation: number[],
    material = 'velvet',
  ) {
    parts[name] = { shape: 'sphere', position, dimensions, rotation, material }
  }
  for (const side of [-1, 1]) {
    const left = side === -1
    const palm = left ? 57 : 63
    const x = left ? -13.9 : 10.1,
      z = left ? 30 : 35
    // Connect the elbow to the back of the hand and curl the digits over the letter.
    oval(
      'forearm_' + (palm - 1),
      [x + side * 1.4, -12, z - 0.6],
      [8, 15.5, 8.5],
      [-12, 0, side * 7],
      'cocoa',
    )
    oval('mitten_' + palm, [x, -18.25, z], [7.3, 6.4, 9], [0, side * 13, 0], 'coffee')
    for (let k = -1; k <= 1; k++) {
      const reach = k === 0 ? 1 : 0.85
      oval(
        'digit_' + (palm + 2 + k),
        [x - side * (2.4 * reach - k * 0.47), -21.05 - 0.33 * reach, z + 2.46 * k + 0.14],
        [6.5 * reach, 3.65, 3.21],
        [0, side * (8 + k * 7), side * 16],
      )
    }
    oval('thumb' + palm, [x + side * 0.32, -19.75, z + 3.53], [3.45, 3.15, 3.5], [0, side * 25, 0])
    const boot = left ? 14 : 19,
      angle = side * (left ? 0.6 : 0.29)
    const X = left ? -13.7 : 3.5,
      Y = left ? -1.6 : 0.45
    function step(lateral: number, forward: number, height: number) {
      return [
        X + lateral * Math.cos(angle) + forward * Math.sin(angle),
        Y + lateral * Math.sin(angle) - forward * Math.cos(angle),
        height,
      ]
    }
    oval(
      'boot_' + boot,
      step(0, 2.6, 8.05),
      [13.35, 15.7, 9.25],
      [0, 0, (angle * 180) / Math.PI],
      'coffee',
    )
    for (let k = -1; k <= 1; k++) {
      oval(
        'toe_' + (boot + 2 + k),
        step(k * 3.53, 8.66 - Math.abs(k) * 1.23, 6.87),
        [5.52, 6.86, 5.96],
        [0, 0, (angle * 180) / Math.PI + 12 * k],
      )
    }
  }
  const saved = await studio.call('replace', { base: revision, label: 'Articulate paws', scene })
  const second = await studio.call('render', {
    ...settings,
    revision: saved.revision,
    changes,
    label: 'Articulated paws',
  })
  const ref = ({ revision, renderId }: { revision: number; renderId: string }) => ({
    revision,
    renderId,
  })
  const report = await studio.call('compare_renders', {
    first: ref(first),
    second: ref(second),
    tolerance: 2,
  })
  copyFileSync(report.path, new URL('Pip paw review.html', output))
  copyFileSync(second.png, new URL('Pip paws.png', output))
  const project = await studio.call('export', { revision: saved.revision, renderId: second.renderId })
  copyFileSync(project.project, new URL('Pip paws.json', output))
  copyFileSync(project.asset, new URL('Pip paws.glb', output))
  console.log(report.metrics)
} finally {
  studio.close()
}
