import * as T from 'three'
import { hood, type hoodPanel } from './hood.js'

export function hoodView(parent: T.Group, paint: T.MeshStandardMaterial) {
  const surface = new T.BufferGeometry()
  const positions = new T.Float32BufferAttribute(new Float32Array(hood.nodes.length * 3), 3)
  surface.setAttribute('position', positions)
  surface.setIndex(hood.triangles)
  const panel = new T.Mesh(surface, paint.clone())
  panel.material.side = T.DoubleSide
  panel.receiveShadow = panel.castShadow = true
  const edges = new T.BufferGeometry()
  const points = new T.Float32BufferAttribute(new Float32Array(hood.links.length * 6), 3)
  const colors = new T.Float32BufferAttribute(new Float32Array(hood.links.length * 6), 3)
  edges.setAttribute('position', points)
  edges.setAttribute('color', colors)
  const wire = new T.LineSegments(
    edges,
    new T.LineBasicMaterial({
      vertexColors: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      transparent: true,
    }),
  )
  wire.renderOrder = 20
  wire.frustumCulled = panel.frustumCulled = false
  wire.visible = false
  parent.add(panel, wire)
  const neutral = new T.Color(0x21374d),
    compression = new T.Color(0x26ddff),
    tension = new T.Color(0xffdd44),
    failure = new T.Color(0xff1837)
  const color = new T.Color()
  return {
    wire,
    update(state: ReturnType<typeof hoodPanel>) {
      const { nodes, links } = state.snapshot()
      nodes.forEach(({ position }, i) => positions.setXYZ(i, ...position))
      positions.needsUpdate = true
      surface.computeVertexNormals()
      let broken = 0
      links.forEach(({ a, b, strain, broken: failed }, i) => {
        if (failed) broken++
        if (!wire.visible) return
        if (failed) color.copy(failure)
        else
          color
            .copy(neutral)
            .lerp(strain < 0 ? compression : tension, Math.min(1, Math.abs(strain) * 14))
        points.setXYZ(2 * i, ...nodes[a].position)
        points.setXYZ(2 * i + 1, ...nodes[b].position)
        colors.setXYZ(2 * i, color.r, color.g, color.b)
        colors.setXYZ(2 * i + 1, color.r, color.g, color.b)
      })
      if (wire.visible) points.needsUpdate = colors.needsUpdate = true
      return broken
    },
  }
}
