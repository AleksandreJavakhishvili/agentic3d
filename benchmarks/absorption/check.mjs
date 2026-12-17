// From studio, run node benchmarks/absorption/check.mjs with a rebuilt release binary.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { loadGlb } from '../../tools/load-verified-glb.mjs'
import { run } from '../native-cli.mjs'

const tint = '#98b8dc'
const glass = { kind: 'glass', ior: 1, roughness: 0, color: tint }

function linear(byte) {
  const x = byte / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}

// Invert display.rs standard tone mapping after decoding sRGB. The common
// exposure factor cancels when we divide by the white glass measurement.
function radiance(byte) {
  assert.ok(byte > 0 && byte < 255, `Clipped panel sample: ${byte}`)
  const y = linear(byte)
  const a = 2.51 - 2.43 * y
  const b = 0.03 - 0.59 * y
  return (Math.sqrt(b * b + 4 * a * 0.14 * y) - b) / (2 * a)
}

function scene(thickness, material, oblique = false) {
  if (oblique === 'reflect') {
    // A ray entering the left face at 30 degrees refracts to sin(theta)=1/3.
    // It hits the upper side above the critical angle, then exits to the right.
    const block = scene(2.4, material)
    block.parts.slab.dimensions = [6, 2.4, 12]
    block.camera = { eye: [-6, -Math.sqrt(3), 0], target: [-3, 0, 0], span: 1 }
    block.environment = { strength: 0 }
    block.lights.panel = {
      position: [9, -3.2, 0],
      target: [3, 0.26, 0],
      size: 3,
      power: 12,
      color: '#ffffff',
    }
    return block
  }
  // A 3-4-5 viewing triangle increases the internal path by 25% at IOR 1.
  return {
    version: 1,
    name: 'Absorption',
    generator: 'assembly',
    parameters: {},
    materials: { sample: material },
    parts: {
      slab: {
        shape: 'box',
        position: [0, 0, 0],
        dimensions: [24, thickness, 12],
        material: 'sample',
      },
    },
    camera: { eye: oblique ? [-12, -16, 0] : [0, -20, 0], target: [0, 0, 0], span: 16 },
    lights: {
      panel: {
        position: oblique ? [12, 16, 0] : [0, 20, 0],
        target: [0, 0, 0],
        size: 20,
        power: 600,
        color: '#ffffff',
      },
    },
    exposure: 0,
  }
}

const home = mkdtempSync(join(tmpdir(), 'agentic3d-absorption-'))
let base = 1
function replace(thickness, material, oblique) {
  const result = run(home, 'replace', {
    base,
    label: 'Absorption',
    select: [],
    scene: scene(thickness, material, oblique),
  })
  base = result.revision
  return base
}

const backend = process.argv[2] ?? 'native'
assert.ok(['native', 'cpu', 'metal'].includes(backend))
async function measure(thickness, material, oblique = false) {
  const options = {
    width: 64,
    height: 64,
    samples: oblique === 'reflect' ? 64 : 4,
    sampleSeed: 42,
    toneMapping: 'standard',
    denoise: false,
  }
  let bytes
  if (backend === 'native') {
    const { png } = run(home, 'render', { revision: replace(thickness, material, oblique), ...options })
    bytes = readFileSync(png)
  } else {
    const { evaluate } = await import('../../src/scene.ts')
    const { traceImage } = await import('../../src/tracer.ts')
    const result = await traceImage(evaluate(scene(thickness, material, oblique)), {
      ...options,
      backend,
    })
    assert.equal(result.backend, backend)
    bytes = result.png
  }
  const { data, width, height } = PNG.sync.read(bytes)
  const rgb = [0, 0, 0]
  for (let y = height / 4; y < (3 * height) / 4; y++) {
    for (let x = width / 4; x < (3 * width) / 4; x++) {
      const offset = 4 * (y * width + x)
      for (let c = 0; c < 3; c++) rgb[c] += radiance(data[offset + c])
    }
  }
  return rgb.map((sum) => sum / ((width * height) / 4))
}

try {
  const color = Array.from(Buffer.from(tint.slice(1), 'hex'), linear)
  for (const mm of [1, 2, 4]) {
    const white = await measure(mm, { ...glass, color: '#ffffff' })
    for (const distance of [2, 4, undefined]) {
      // Legacy glass multiplies by the tint once at entry and once at exit.
      const legacy = distance === undefined
      const exponent = legacy ? 2 : mm / distance
      const sample = await measure(mm, legacy ? glass : { ...glass, attenuationDistance: distance })
      const ratio = sample.map((value, c) => value / white[c])
      const label = `${mm} mm, ${legacy ? 'legacy' : 'attenuationDistance ' + distance + ' mm'}`
      for (const [c, actual] of ratio.entries()) {
        const expected = color[c] ** exponent
        // Allow for 8-bit rounding in both the reference and tinted PNG.
        assert.ok(
          Math.abs(actual - expected) < 0.02,
          `${label}, ${'RGB'[c]} transmission ${actual}, expected ${expected}`,
        )
      }
      console.log(label, ratio.map((v) => v.toFixed(4)).join(' '))
    }
  }

  const control = await measure(4, { ...glass, color: '#ffffff' }, true)
  const angled = await measure(4, { ...glass, attenuationDistance: 4 }, true)
  for (const [i, channel] of color.entries()) {
    assert.ok(Math.abs(angled[i] / control[i] - channel ** 1.25) < 0.02, 'oblique transmission')
  }
  console.log(
    '5 mm path through a 4 mm slab',
    angled.map((x, i) => (x / control[i]).toFixed(4)).join(' '),
  )
  const reflected = await measure(2.4, { ...glass, ior: 1.5, attenuationDistance: 6 }, 'reflect')
  const clear = await measure(2.4, { ...glass, ior: 1.5, color: '#ffffff' }, 'reflect')
  const through = reflected.map((x, i) => x / clear[i])
  console.log('Refraction and internal reflection', through.map((x) => x.toFixed(4)).join(' '))
  for (const [i, channel] of color.entries()) {
    const expected = channel ** (3 / Math.sqrt(8))
    assert.ok(Math.abs(through[i] - expected) < 0.02, 'reflected transmission')
  }
  const medium = { ...glass, attenuationDistance: 4, ior: 1.5 }
  const asset = join(home, 'volume.glb')
  if (backend === 'native') {
    const exported = run(home, 'export_glb', { revision: replace(2, medium) })
    writeFileSync(asset, readFileSync(exported.asset))
  } else {
    const { evaluate } = await import('../../src/scene.ts')
    const { glb } = await import('../../src/glb.ts')
    writeFileSync(asset, await glb(evaluate(scene(2, medium)), { shot: false }))
  }
  const loaded = await loadGlb(asset)
  const surface = loaded.scene.getObjectByName('slab').material
  assert.equal(surface.thickness, 1)
  assert.equal(surface.attenuationDistance, 0.004)
  assert.equal(surface.color.getHexString(), 'ffffff')
  assert.equal('#' + surface.attenuationColor.getHexString(), tint)
  if (backend === 'native') {
    const matte = { kind: 'matte', color: tint, roughness: 0 }
    replace(1, matte)
    assert.throws(
      () => replace(1, { ...matte, attenuationDistance: 2 }),
      (error) => error.status > 0 && /material|attenuation|glass/i.test(error.stderr),
      'Expected attenuationDistance to be rejected on matte',
    )
  }
  console.log(backend, 'absorption checks passed')
} finally {
  rmSync(home, { recursive: true, force: true })
}
