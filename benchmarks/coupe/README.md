# Coupe comparison on Apple M5 Max

## Independent one-shot builds

Two fresh agents using the same model and reasoning effort received the same [art brief](prompt.txt), plus tool-specific setup instructions. Each had a 7,500-byte script limit and could repair execution errors. Neither received the other design or visual feedback. One trial per tool is too little to estimate typical costs or declare a general winner.

| Agentic3D | Blender Cycles |
| --- | --- |
| ![Agentic3D independent build](agentic3d/result.png) | ![Blender independent build](blender/result.png) |
| [Compose script](agentic3d/make.ts) | [Python script](blender/coupe.py) |

Agentic3D shows finer vent, lamp and trim details. The hood bulge and window trim have abrupt joins. Blender has smoother fender transitions and cleaner floor shadows. Its windscreen and rims have less contrast. Neither image establishes automotive photorealism. The independent Agentic3D artist used extrusion for the main body. The loft example below is a different car.

| Authoring measurement | Agentic3D | Blender |
| --- | ---: | ---: |
| Original script bytes | 3,970 | 5,079 |
| Tool calls | 12 | 9 |
| Uncached input tokens | 15,723 | 8,930 |
| Cached input tokens | 226,667 | 134,168 |
| Output tokens | 3,556 | 3,223 |
| Total tokens including cache hits | 245,946 | 146,321 |

[Usage extraction](../../tools/agent-cost.mjs) counts the entire isolated authoring task including context, documentation, tool results and execution repairs. The input totals include repeated cached context. These are token counters, not dollar charges. Agentic3D took more tokens in all three billing categories despite a shorter script. Only the relative Compose import was adjusted for the repository location. To rerun, use a scratch copy because these scripts write their output in place.

## Identical mesh render

![Agentic3D left and Blender right](matched.png)

The coordinator generated a [different coupe](../../examples/loft-coupe.ts) using lofted panels. Both renderers received the same 79,856 triangles, normals, base colors, material parameters, orthographic framing and three rectangular lights. The benchmark disables environment illumination and fixes exposure at zero. It differs from the standalone example's metered studio lighting. A single Blender mesh holds the supplied triangle stream. The Blender file is not a parametric reconstruction.

Both engines ran at 960 × 600 and 64 samples per pixel. Agentic3D used its filmic curve, progressive sampler and edge-aware filter. Cycles 4.5.3 LTS used AgX and OpenImageDenoise with adaptive sampling off. Shader models, bounce handling, denoising and display curves differ. The target is equal nominal sampling, not equal noise or image quality. Cycles gave smoother shadow gradients, particularly under the car. Agentic3D showed more residual grain.

| Median of three warm renders | Agentic3D | Cycles | Cycles time / Agentic3D time |
| --- | ---: | ---: | ---: |
| Metal GPU | 200 ms | 1,272 ms | 6.36 |
| CPU | 2,983 ms | 3,592 ms | 1.20 |

[Raw timings, hardware and hashes](render.json) include a separate warm-up. Timed calls include writing PNGs. Scene authoring and Blender import are outside the timer. Agentic3D calls the renderer from Node and includes frame encoding. Times measure these workflows on one machine.

On macOS, /usr/bin/time -l reported maximum resident sizes of 283 MiB for the combined Node benchmark, 1,135 MiB for Blender Metal and 835 MiB for Blender CPU. The Node driver launches separate renderer processes. These readings do not isolate render memory, aggregate simultaneous child usage or give comparable GPU memory totals. No memory efficiency ranking follows from them.

To reproduce the matched trial on a Metal-capable Mac with both renderers installed, run from studio.

```sh
npm run rigid:build
BLENDER=/Applications/Blender.app/Contents/MacOS/Blender sh benchmarks/cost/run.sh coupe
```

The script prints its temporary output folder. Open metal.html or cpu.html for full-resolution comparisons. The production runtime never calls Blender.

## Drive the Agentic3D build

Run these commands in studio to turn the saved [artist assembly](agentic3d/scene.json) into a playable offline game.

```sh
npm run rigid:build
node --import tsx examples/package-solara.ts ../Coupe/Drive
```

Open `../Coupe/Drive/index.html` in Chrome. Watch the bundled replay or press R to restart under manual control. Use W and S for throttle and reverse, A and D for steering, Space to brake and P to pause. Cross both green gates in order. The adjacent scene.json is the editable project.

The [rig](../../examples/solara.ts) replaces the Canal Sprint kart visuals with the generated coupe. It maps the original tire IDs and their rim assemblies to four wheel mounts, scales to the course wheelbase, rotates the nose toward +Y and uses a tracking camera. The physics model uses one box chassis and raycast suspension, including tire grip and braking. The decorative trim has no separate collision geometry. This is an arcade driving model. The independent Blender scene remains a static render asset.

Run `TEST_CHROME=1 node --import tsx --test tests/vehicle.test.ts` for the replay and offline keyboard tests.
