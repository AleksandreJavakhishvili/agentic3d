# Glass absorption by path length

An optional material field, `attenuationDistance`, sets the distance in millimetres over which white light takes on the glass color. The CPU and Metal tracers convert the sRGB color to linear RGB and multiply throughput by each channel raised to the power of distance travelled divided by the reference distance. Internal reflections keep the current medium. Omit this field for the original tint at each crossing.

| Scene | Original crossings | Path length |
|---|---|---|
| Allegra, blue glass, 3 mm | ![Blue ring before](allegra-legacy.png) | ![Blue ring with absorption](allegra-volume.png) |
| Openwork, lagoon glass, 5 mm | ![Pendant before](openwork-legacy.png) | ![Pendant with absorption](openwork-volume.png) |

The [paired renders](pairs.mjs) use the same camera, geometry, finish, light panels and seed within each pair. Both original PNGs matched the prior 9871501 release CPU build byte for byte on the same machine. All images use 640 × 480 pixels, 96 progressive samples, guided filtering and filmic tone mapping. The ring shows lighter facets and visible colored noise. The pendant difference is subtle. These choices illustrate the controls and do not represent measured gemstone spectra or a blind quality rating.

## Physical checks

[check.mjs](check.mjs) measures the central region of a backlit block with color `#98b8dc`. It inverts the standard tone curve and normalizes each channel by an otherwise identical white control. With a 2 mm reference distance the measured linear transmission was as follows.

| Glass thickness | Red | Green | Blue |
|---|---:|---:|---:|
| 1 mm | 0.5616 | 0.6933 | 0.8530 |
| 2 mm | 0.3173 | 0.4828 | 0.7136 |
| 4 mm | 0.0981 | 0.2299 | 0.5171 |

The Rust CLI, standalone CPU and Metal passed the same 0.02 absolute channel tolerance for both 2 and 4 mm reference distances, legacy glass and a 5 mm oblique path through a 4 mm block. At IOR 1.5 a ray entering at 30 degrees travels 6 × 3 / √8 mm through a 6 mm block with one total internal reflection. Rust and standalone CPU measured (0.2926, 0.4569, 0.6991), Metal (0.2925, 0.4570, 0.6990). Results rounded to four decimals. The test also checks both GLB writers with a validator and an independent loader.

From the studio directory after a release build, run the following commands. Metal needs compatible Apple hardware. Set AGENTIC3D_BASELINE to a previous binary for exact legacy PNG checks.

```sh
node benchmarks/absorption/check.mjs
node --import tsx benchmarks/absorption/check.mjs cpu
node --import tsx benchmarks/absorption/check.mjs metal
node benchmarks/absorption/pairs.mjs
```

## Scope

Use closed, outward-facing glass solids with air between them. The integrators track one absorbing medium. Nested or intersecting media, scattering, surface tint independent of volume color and spectral calibration remain open. The check covers transmission along camera paths. It does not validate caustic intensity or shadow transport.

Both GLB writers use [KHR_materials_volume](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_materials_volume) with white boundary color and the requested linear absorption color. The distance scales with the exported model in metres. A thickness factor of one local mesh unit signals a volume and provides a constant approximation for raster viewers. Actual ray lengths depend on the renderer. Readers without volume support may show clear glass.
