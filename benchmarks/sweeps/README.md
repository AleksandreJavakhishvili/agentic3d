# Continuous sweep study

Run `node --import tsx benchmarks/sweeps/review.ts` from studio on a Metal Mac or add `--cpu`. The script reads the original round-six project and holds the exposure at the [metered setting](../exposure/metal.json). It writes a separate offline comparison, PNG, editable scene and GLB beside the repository. Both renders use 1,024 square, 64 progressive samples, denoising and filmic output. The previous submissions are untouched.

Parts 5–11 are the seven adjacent tube segments. The [general join command](../../docs/MODELING.md#continuous-material-bands) merges their paths into 84 spans with a 32-sided cross-section. Twelve internal caps accounting for 384 triangles disappear. The affected geometry goes from 5,824 triangles to 5,440. The new miter sections also change the surface locally. The other objects, including the separate tip, stay unchanged. No new blind score or cost comparison is implied.

The [independent cable example](../../examples/coil.ts) builds material bands directly. Tests compare all triangle positions and normals against an unsplit sweep before and after GLB exchange, including closed loops. A STEP round trip checks that a complete banded tube forms a valid solid while a single selected band remains open.
