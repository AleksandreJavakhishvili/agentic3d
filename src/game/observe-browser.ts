import * as T from 'three'
import type { Frame } from '../types.js'
import { sandboxViewport } from './sandbox-viewport.js'

type Snapshot = Parameters<ReturnType<typeof sandboxViewport>['draw']>[0]

// A separate, unlit depth pass encodes one object per pixel. The packed
// RGB codes are deliberately spaced apart for a human-readable ID image.
function openInspector(frame: Frame, watch: string[]) {
  const { pose, draw, camera, renderer, meshes } = sandboxViewport(frame)
  const { width, height } = renderer.domElement
  const target = new T.WebGLRenderTarget(width, height)
  const ids = new T.Scene()
  const names = new Map<number, string>()
  const objects = new Map<string, T.Mesh>()
  const palette: Record<string, string> = {}
  for (const [name, source] of meshes) {
    const code = ((names.size + 1) * 0x9e3779) & 0xffffff
    names.set(code, name)
    palette[name] = '#' + code.toString(16).padStart(6, '0')
    const color = new T.Color().setHex(code, T.LinearSRGBColorSpace)
    const mesh = new T.Mesh(source.geometry, new T.MeshBasicMaterial({ color, toneMapped: false }))
    mesh.matrixAutoUpdate = false
    objects.set(name, mesh)
    ids.add(mesh)
  }
  ids.background = new T.Color(0)
  function read(out: Uint8Array) {
    renderer.render(ids, camera)
    renderer.readRenderTargetPixels(target, 0, 0, width, height, out)
  }
  const all = new Uint8Array(width * height * 4)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  const image = context.createImageData(width, height)
  function encode() {
    for (let y = 0; y < height; y++) {
      const start = (height - 1 - y) * width * 4
      image.data.set(all.subarray(start, start + width * 4), y * width * 4)
    }
    context.putImageData(image, 0, 0)
    return canvas.toDataURL('image/png').split(',')[1]
  }
  const one = new Uint8Array(all.length)
  const view = new T.Matrix4()
  const frustum = new T.Box3(new T.Vector3(-1, -1, -1), new T.Vector3(1, 1, 1))
  function inspect(name: string) {
    const mesh = objects.get(name)
    if (!mesh || !meshes.get(name)!.visible) return { state: 'hidden' as const, visiblePixels: 0 }
    const modelViewProjection = new T.Matrix4().multiplyMatrices(view, mesh.matrix)
    const positions = mesh.geometry.getAttribute('position')
    const index = mesh.geometry.index
    const projected = new T.Box3()
    const point = new T.Vector3()
    for (let i = 0; i < (index?.count ?? positions.count); i++) {
      point.fromBufferAttribute(positions, index ? index.getX(i) : i).applyMatrix4(modelViewProjection)
      projected.expandByPoint(point)
    }
    const clippedBy: string[] = []
    for (const [axis, low, high] of [
      ['x', 'left', 'right'],
      ['y', 'bottom', 'top'],
      ['z', 'near', 'far'],
    ] as const) {
      if (projected.min[axis] < -1) clippedBy.push(low)
      if (projected.max[axis] > 1) clippedBy.push(high)
    }
    if (!projected.intersectsBox(frustum))
      return { state: 'outside' as const, visiblePixels: 0, clippedBy }
    mesh.visible = true
    read(one)
    mesh.visible = false
    let visible = 0,
      total = 0,
      left = width,
      right = -1,
      top = height,
      bottom = -1
    const blockers = new Map<string, number>()
    for (let i = 0; i < one.length; i += 4) {
      if (!(one[i] | one[i + 1] | one[i + 2])) continue
      total++
      const owner = names.get((all[i] << 16) | (all[i + 1] << 8) | all[i + 2])
      if (owner !== name) {
        if (owner) blockers.set(owner, (blockers.get(owner) ?? 0) + 1)
        continue
      }
      visible++
      const x = (i / 4) % width,
        y = height - 1 - Math.floor(i / 4 / width)
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
    return {
      state: !total
        ? ('no-samples' as const)
        : !visible
          ? ('occluded' as const)
          : visible === total
            ? ('visible' as const)
            : ('partial' as const),
      clippedBy,
      visiblePixels: visible,
      projectedPixels: total,
      visibleFraction: total ? visible / total : null,
      bounds: visible ? { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } : null,
      blockers: [...blockers]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([object, pixels]) => ({ object, pixels })),
    }
  }
  return (state: Snapshot, photo: boolean, profile = false) => {
    let renderStats
    if (photo || profile) {
      // Include shadow maps, then snapshot before the separate ID and visibility passes.
      const info = renderer.info
      const reset = info.autoReset
      info.autoReset = false
      try {
        info.reset()
        draw(state)
        const { calls, triangles } = info.render
        renderStats = { calls, triangles }
      } finally {
        info.autoReset = reset
      }
    } else {
      pose(state)
      camera.updateMatrixWorld()
    }
    view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    for (const [name, mesh] of objects) {
      const source = meshes.get(name)!
      mesh.geometry = source.geometry
      mesh.visible = source.visible
      // Game meshes are direct scene children with world-space transforms.
      mesh.matrix.copy(source.matrix)
      mesh.matrixWorldNeedsUpdate = true
    }
    renderer.setRenderTarget(target)
    try {
      read(all)
      for (const obj of objects.values()) obj.visible = false
      const observations = Object.fromEntries(watch.map((name) => [name, inspect(name)]))
      const detail =
        photo && frame.scene.game?.detailPixels
          ? Object.fromEntries(
              watch.map((name) => {
                const original = frame.model.meshes[frame.model.objects[name].mesh]
                const selected = meshes.get(name)!
                return [
                  name,
                  {
                    sourceTriangles: original.indices.length / 3,
                    selectedTriangles: selected.geometry.index!.count / 3,
                  },
                ]
              }),
            )
          : undefined
      return {
        renderStats,
        detail,
        mask: photo ? encode() : '',
        palette: photo ? palette : {},
        observations,
      }
    } finally {
      renderer.setRenderTarget(null)
    }
  }
}
declare global {
  interface Window {
    openInspector: typeof openInspector
    inspectSandbox: ReturnType<typeof openInspector>
  }
}
window.openInspector = openInspector
