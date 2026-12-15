# CAD export

Call `exportCad` from `src/cad.ts` with an evaluated frame and its revision.
The CAD worker uses Python 3.11 and `cadquery-ocp-novtk` for STEP.
Run these commands from `studio/` to set up the default interpreter.

```sh
uv venv --python 3.11 ../.venv
# macOS and Linux
uv pip install --python ../.venv/bin/python -r requirements.txt
# Windows (PowerShell), use this install command instead
uv pip install --python ../.venv/Scripts/python.exe -r requirements.txt
```

To use another environment, set `AGENTIC3D_PYTHON` to its Python executable.
Studio checks that variable first, then `EXPLORATIUM_PYTHON`, then the platform
path shown above. CAD export itself needs neither Blender nor a C++ compiler.

```ts
const all = await exportCad(frame, revision, 'step')
const metal = await exportCad(frame, revision, 'stl', 'metal')
```

Each call creates a unique folder under `local/exports` and returns
`{ path, revision, format, units, material, objects, solids, surfaces, triangles }`.
The material argument matches an exact scene material ID. On Allegra, `metal`
includes the shank and claws and excludes the stones. An empty selection fails.
Coordinates are Z up in millimetres. The files contain geometry only.

## Choosing a format

- **STEP** uses analytic OpenCascade solids for boxes, circular cylinders and
  cones, spheres and the generated torus. Objects remain separate. Curved
  solids can extend slightly beyond the sampled viewport mesh.
- **STEP extrusions** export each procedural `extrude` part as a closed
  OpenCascade solid. Each cap is one planar face with an inner loop for each
  through hole. Bevels add planar faces around both ends of the outer wall
  and every hole. Part dimensions scale the entire profile, including bevels.
  `creaseAngle` affects shading only. Export fails if the extrusion cannot
  form a valid solid.
- **STEP heightfields** sew the top triangles, perimeter walls and base into a checked solid. The [terrain tests](../tests/cad.test.ts) reimport both diagonal choices and check volume and bounds. Dense grids increase sewing time and file size.
- **STEP sweeps** sew the evaluated triangles of a complete procedural sweep into a checked solid. This preserves the polygonal cross-section. Large sweeps can take longer to export and produce large files. Complete material bands sharing one shape and an identical transform export as one object when they cover every span exactly once. A partial selection stays open. The same grouping applies to STL. Export fails if sewing or solid validation fails.
- **Faceted STEP** covers arbitrary meshes, Allegra, elliptical cylinders and
  cones, stretched spheres and sheared primitives. The worker writes planar
  triangle faces directly into the AP214 file. Instances share a representation
  at each mesh scale. Import all roots to include both solids and surfaces in
  mixed scenes.
- **Binary STL** uses the evaluated triangles and transformed face normals.
  Select millimetres on import because STL has no standard unit field.

`solids` and `surfaces` count objects. `triangles` counts exported facets across
all instances, excluding all STEP solids. Zero-area triangles are skipped.
Mesh surfaces are exported as open shells, even for visually closed objects.
Neither format fuses intersections or repairs gaps. For manufacturing, check
the imported geometry, sew surfaces and resolve overlaps as needed. Selecting
only metal does not produce a single watertight casting.

## CPU renderer compiler requirements

Image rendering builds `native/cpu.cpp` on first use. The compiler and standard
library must support C++20, including `std::jthread` and `std::endian`.

- **Windows** — Use Visual Studio 2022 Build Tools with Desktop development
  with C++ and a Windows SDK. Start Studio from a Developer shell for your
  architecture so the compiler, headers and linker are available. Studio tries
  `cl.exe`, `clang-cl.exe`, then `g++.exe`, `clang++.exe` and `c++.exe`.
  For MinGW-w64 use a recent toolchain with POSIX threads and keep its
  runtime DLLs on PATH.
- **Linux** — Use a recent GCC or Clang with C++ development headers and
  pthread support. Studio tries `c++`, `g++`, then `clang++`.
- **macOS** — Use current Xcode Command Line Tools for Apple Clang and
  libc++. Automatic rendering on Apple silicon tries Metal with `swiftc`
  first and falls back to CPU.

Set `CXX` to a single compiler executable name or path without flags to override
discovery. Studio reuses binaries in `.local/bin` across runs until the source
is newer. To switch compilers immediately, remove the matching CPU binary
with Studio stopped, then restart.

## Round-trip checks

Run from `studio/` on macOS or Linux to include both large ring STEP imports.
The independent STEP reader in `tests/cad.test.ts` currently calls
`../.venv/bin/python` directly, even when the export worker uses an override.

```sh
TEST_CAD_RING=1 node_modules/.bin/tsx --test tests/cad.test.ts
```

The tests read STEP with OpenCascade and binary STL with Three.js. They compare
world bounds to the evaluated geometry within 0.00001 mm and check imported
solid validity or triangle counts. For a rotated, stretched plate with two
through holes, they also compare the imported volume with the integrated
cross-sectional area with and without bevels. The default Allegra example produced these
results in both formats, with bounds rounded to four decimal places.

| Selection | Triangles | Minimum XYZ (mm) | Maximum XYZ (mm) |
| --- | ---: | --- | --- |
| All | 184,450 | −10.6184, −10.6354, −1.5648 | 10.6148, 10.4500, 1.5648 |
| Metal | 170,256 | −10.5150, −10.4646, −1.4437 | 10.5150, 10.4500, 1.4437 |
