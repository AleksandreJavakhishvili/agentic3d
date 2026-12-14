import type { BufferAttribute, BufferGeometry } from 'three'

// Studio and game playback share fixed topology and update only vertex data.
export function updatePositions(geometry: BufferGeometry, positions: number[]) {
  const position = geometry.getAttribute('position') as BufferAttribute
  position.set(positions)
  position.needsUpdate = true
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
}
