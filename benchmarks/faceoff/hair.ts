// Recover guides from the artist's original append-only grid batches. The
// dimensions here correspond to ball(8,5) and strand(25,6) in make.ts.
import { Vector3 } from 'three'
import { assetBounds } from '../../src/assets.js'
import { groom } from '../../src/groom.js'
import type { Scene } from '../../src/types.js'

type XYZ = [number, number, number]
export function addHair(scene: Scene) {
  const short: XYZ[][] = [],
    long: XYZ[][] = []
  const assets = { ...scene.assets }
  for (const part of Object.values(scene.parts!)) {
    if (!/Hair|Locks/.test(part.material)) continue
    const { indices } = scene.assets![part.asset!]
    const positions = scene.assets![part.asset!].positions.slice()
    const retained: number[] = []
    let firstCorner = 0
    let start = 0,
      end = 0
    function center(i: number, n: number) {
      const c = new Vector3()
      for (let j = 0; j < n; j++) c.add(new Vector3().fromArray(positions, 3 * (start + i + j)))
      return c.divideScalar(n)
    }
    function grid(stop: number) {
      // Keep original scalp and facial details, with the same asset bounds.
      if (end - start !== 156) for (let i = firstCorner; i < stop; i++) retained.push(indices[i])
      firstCorner = stop
      if (end - start === 156) {
        const arc = [0, 3, 6, 9, 12, 15, 18, 21, 25].map((i) => center(i * 6, 6).toArray())
        long.push(arc)
      }
      if (end - start === 48) {
        const root = center(0, 48)
        const radius = center(40, 8).distanceTo(root)
        const axis = root
          .clone()
          .sub(new Vector3(-24.8, 0, 54.5))
          .normalize()
        // Shrink the old curls into a dark undercoat to avoid holes between roots.
        for (let j = start; j < end; j++)
          new Vector3()
            .fromArray(positions, 3 * j)
            .lerp(root, 0.21)
            .toArray(positions, 3 * j)
        short.push(
          [0, 0.75, 1.45].map((t) =>
            root
              .clone()
              .addScaledVector(axis, radius * t)
              .toArray(),
          ),
        )
      }
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i],
        b = indices[i + 1],
        c = indices[i + 2]
      if (i && Math.min(a, b, c) >= end) {
        grid(i)
        start = end
      }
      end = Math.max(end, a + 1, b + 1, c + 1)
    }
    grid(indices.length)
    assets[part.asset!] = {
      positions,
      indices: retained,
      reference: assetBounds(scene.assets![part.asset!].positions),
    }
  }
  if (short.length !== 2920 || long.length !== 815) throw Error('Unexpected portrait guide layout')
  const edited = {
    ...scene,
    materials: {
      ...scene.materials,
      glints: { ...scene.materials.AzureLocks, color: '#714137', roughness: 0.37 },
    },
    assets,
    parts: { ...scene.parts },
    shapes: { ...scene.shapes },
  }
  for (const [style, paths] of [
    ['waves', long],
    ['curls', short],
  ] as const) {
    const swept = style === 'waves'
    const batch = swept ? 140 : 250
    for (let i = 0; i < paths.length; i += batch) {
      const { changes } = groom(edited, {
        name: style + i,
        material:
          swept && i === 0
            ? 'glints'
            : (swept ? 'Azure' : 'Crimson') + (i % (3 * batch) === 0 ? 'Locks' : 'Hair'),
        guides: paths.slice(i, i + batch),
        radius: swept ? 0.029 : 0.025,
        width: swept ? 0.21 : 0.19,
        clump: 0.25,
        steps: swept ? 2 : 4,
        count: swept ? 11 : 6,
        seed: i + 34,
        wave: swept ? 0.14 : 0.102,
        turns: swept ? 1.3 : 1.25,
      })
      Object.assign(edited.parts, changes.parts)
      Object.assign(edited.shapes, changes.shapes)
    }
  }
  return edited
}
