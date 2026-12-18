# Studio backdrop grain

Two fresh reviewers saw unlabeled pairs in opposite orders and both preferred the new render on each rover. They cited smoother backgrounds and cleaner contact shadows with similar tire and face detail. Both still saw dark flecks under the chassis and slight edge aliasing. These are fixed-scene comparisons with the previous Rust renderer, separate from the [timed creation trial](../rover/README.md).

| 32 samples on CPU | Previous studio | Revised studio |
|---|---|---|
| Rover 1 | ![Earlier first rover](../rover/agentic3d-1/revised.png) | ![First rover](rover1-studio.png) |
| Rover 2 | ![Earlier second rover](../rover/agentic3d-2/revised.png) | ![Second rover](rover2-studio.png) |

## Follow-up against Blender

Two additional blind agent reviewers each preferred Blender on both revised rovers. The first chose 1B and 2A. The second saw reversed labels and chose 1A and 2B. They cited smoother reflections, cleaner edges and shadows, and more detailed wheels. These images combine modeling and rendering differences. We rerendered the saved Agentic3D scenes and reused the original Blender images, so this review cannot update the creation times or token counts.

| Scene | Agentic3D after filtering | Blender 4.5.3 |
|---|---|---|
| Rover 1 | ![Native 1](rover1-studio.png) | ![Cycles 1](../rover/blender-1/revised.png) |
| Rover 2 | ![Native 2](rover2-studio.png) | ![Cycles 2](../rover/blender-2/revised.png) |

## Image checks

[Raw measurements](results.json) compare f0e86a7 with the revised filter. Each scene uses two paired seeds and both CPU and Metal. A separate CPU render at 512 samples with split sampling and no denoising supplies the reference. The [score script](../gloss/score.mjs) measures RGB RMSE in 8-bit PNG values. The reference still contains noise. Seed difference measures stability and can improve with excessive blur, so we also measured reference and edge error.

| Reduction | Rover 1 | Rover 2 |
|---|---:|---:|
| Upper backdrop, reference error | 24.96–25.10% | 18.78–20.19% |
| Upper backdrop, seed difference | 63.29–63.34% | 57.55–57.57% |
| Tire and shadow region, reference error | 9.39–9.67% | 7.10–7.63% |
| Full image, reference error | 7.15–7.28% | 4.68–4.72% |

On each 512 px square frame, the backdrop comprises the outer 90 columns on either side in the first 200 rows. The tire and shadow region covers columns 40–469 and rows 400–474 inclusive, starting at zero. It includes tires and some floor, so the score cannot establish shadow accuracy alone. Full-frame error fell across all 32 comparisons including two birds, speaker, pendant, character and lamp. Gains ranged from 0.04% on the pendant to 14.47% on the character. Some bright and gold masks regressed by under 0.02%.

## Algorithm and cost

At more than 16 samples, studio mode checks up to ten pairs per axis on nearly planar matte surfaces. It stops at changes in material, depth, orientation, sampling or strong color contrast. Paired neighbors keep linear gradients intact. A first version with six pairs and a stricter noise threshold reduced backdrop seed differences by 40–43%. The wider filter improved this measure and the reference scores. It can still soften subtle details. No scene names or object labels enter the algorithm.

Each pass reads an immutable input and splits the output across at most eight workers. Small buffers stay serial. All 32 candidate PNGs matched the serial version of the revised filter byte for byte. In a preliminary serial trial the new filter added 22.58 ms in median paired Metal time. After parallelizing the shared denoising passes, the complete CLI call on rover 2 measured as follows.

| Backend | Previous median | Updated median | Median paired change |
|---|---:|---:|---:|
| [Metal](metal.json) | 185.15 ms | 153.38 ms | −30.71 ms |
| [CPU](cpu.json) | 2,742.02 ms | 2,576.61 ms | −202.11 ms |

One warm-up pair and eight measured pairs alternated run order. Medians of paired differences differ from the difference of medians. These times include process startup, project access and PNG encoding. They describe one Mac and one scene. They do not isolate tracing performance.

## Reproduce

From studio with npm dependencies installed, build both native executables using the same flags. We used release builds with web-export and metal, CARGO_PROFILE_RELEASE_LTO=false and CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16. Omit Metal on unsupported hosts. Start with an empty .local/backdrop directory because reference renders are cached.

```sh
export COMPARE_BACKDROP=1
export AGENTIC3D_BASELINE=/absolute/path/to/f0e86a7/agentic3d
node benchmarks/gloss/render.mjs reference
for backend in cpu metal; do
  BACKEND=$backend AGENTIC3D_CANDIDATE=$AGENTIC3D_BASELINE node benchmarks/gloss/render.mjs previous
  BACKEND=$backend node benchmarks/gloss/render.mjs studio
  BACKEND=$backend node benchmarks/backdrop/time.mjs
done
node benchmarks/gloss/score.mjs > .local/backdrop/results.json
```
