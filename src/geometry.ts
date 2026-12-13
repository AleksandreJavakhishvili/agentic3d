import type { BufferGeometry } from 'three'
import type { Geometry } from './types.js'
export function serialize(g: BufferGeometry): Geometry {
  const positions = Array.from(g.getAttribute('position').array)
  return {
    positions,
    normals: Array.from(g.getAttribute('normal').array),
    indices: g.index
      ? Array.from(g.index.array)
      : Array.from({ length: positions.length / 3 }, (_, i) => i),
  }
}
