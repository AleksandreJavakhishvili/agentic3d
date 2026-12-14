# Surface fiber study

From the studio directory run `node --import tsx benchmarks/fibers/review.ts` on Metal or append `--cpu`. The script writes a blind review HTML file, the coated PNG and a GLB beside the studio folder.

The control is the [continuous sweep](../sweeps/README.md) from Pip round six. Both images use the same geometry under the coat, camera, exposure, materials, panel lights, progressive sampling, filmic development and denoising at 1024 square and 64 samples. The added geometry uses 48,400 strands across seven sweep sections and both ellipsoids at the tip. Each comb follows its section's end-to-end direction. The ellipsoids use the last direction in their own local coordinates.

The added 484,000 triangles break up the silhouette and darken the bands through self-shadowing. This also adds visible texture noise and can make the tail look different from the rest of the smooth character. The GLB passed validation without warnings or errors. This is a follow-up on an existing submission. It does not change the original artist scores, measure a new agent's cost or establish a preference over another renderer.
