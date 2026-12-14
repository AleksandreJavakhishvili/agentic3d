# Author an assembly

Save as `make.ts` in the studio root. Run `node --import tsx make.ts` in a disposable output directory or give `save` an existing destination directory as its fifth argument. Paths default to the working directory.

```ts
import { compose } from './src/compose.js'
const { mat, add, box, tube, light, save } = compose('Loop')
mat('ink', '#233044', 0.4)
mat('gold', '#f2b455', 0.22, 'metal')
box('ink', [0, 0, 0.2], [4, 3, 0.4], 0.1)
add('sphere', 'gold', [0, 0, 1.6], [1, 1, 1])
tube('gold', Array.from({length:49}, (_, i) => {
  const t = Math.PI*i/24
  return [1.15*Math.cos(t), 0, 1.6+1.15*Math.sin(t)]
}), 0.09)
light([-4, -5, 8], 5, 900, '#fff2df')
light([3, 4, 5], 3, 500)
await save([3, -15, 6], [0, 0, 1.5], 5)
```

Z up, front −Y, mm. `add(shape, material, center, fullDimensions, rotationXYZDegrees?)` returns a part ID. Use box, sphere, cylinder, cone or a [shape object](MODELING.md). Cylinder and cone axes run along Z. The rounded `box` helper caps its radius at 49.9% of the shortest side. `tube` takes 2–128 world points and a radius or one radius per point. Repeat the first point and radius to close a loop. Avoid tight bends and crossing spans.

`light(position, size, power, hex?, target?)` defaults to white aimed at the camera target. `save(eye, target, span, options?, dir?)` writes scene.json and result.png, replacing existing files. Defaults are 1024 square, 64 samples, progressive, filmic and denoised. Set `{backend:'metal'}` or `{backend:'cpu'}` for explicit hardware. Use `scene(eye,target,span)` for a portable project without rendering. No history entry is created.
