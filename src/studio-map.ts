import * as THREE from 'three'

// Vertical silk panels, black flags and a warm floor in a Z-up studio.
// Three prefilters this panorama for rough metals. Gems sample it directly.
export function studioMap() {
  const width = 1024,
    height = width / 2
  const pixels = new Uint16Array(width * height * 4)
  const half = THREE.DataUtils.toHalfFloat
  const smooth = THREE.MathUtils.smoothstep
  let offset = 0
  for (let j = 0; j < height; j++) {
    const latitude = Math.PI * ((j + 0.5) / height - 0.5)
    const y = Math.sin(latitude),
      radius = Math.cos(latitude)
    for (let i = 0; i < width; i++) {
      const longitude = 2 * Math.PI * ((i + 0.5) / width - 0.5)
      const x = radius * Math.cos(longitude),
        z = radius * Math.sin(longitude)
      const angle = Math.atan2(y, x)
      const flags = Math.cos(5 * angle + 0.7 * z) + 0.55 * Math.sin(9 * angle)
      const silk = smooth(flags, -0.25, 0.06) * (0.9 + 0.48 * Math.sin(3 * angle + z))
      const strip = smooth(Math.cos(7 * angle - 0.6), 0.945, 0.99)
      const floor = 1 - smooth(z, -0.54, -0.32)
      const ceiling = smooth(z, 0.72, 0.81)
      const overhead = smooth(z, 0.37, 0.58) * (1 - smooth(z, 0.58, 0.66)) * (1 + 0.82 * x)
      const wall = (0.025 + silk + 4 * strip) * smooth(Math.abs(z + 0.08), 0.025, 0.095)
      const light =
        wall * (1 - floor - ceiling) + floor * (0.69 + 0.47 * x) + ceiling * (2 + x) + overhead
      pixels[offset++] = half(light * (1 + 0.04 * floor))
      pixels[offset++] = half(light)
      pixels[offset++] = half(light * (1.04 - 0.11 * floor))
      pixels[offset++] = half(1)
    }
  }
  const map = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.HalfFloatType)
  map.mapping = THREE.EquirectangularReflectionMapping
  map.wrapS = THREE.RepeatWrapping
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  return map
}
