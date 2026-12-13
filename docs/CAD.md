# CAD export

Call `exportCad` from `src/cad.ts` with an evaluated frame and its revision.
The CPU worker runs under `../.venv/bin/python` and uses
`cadquery-ocp-novtk` for STEP. No Blender process is involved.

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
- **Faceted STEP** covers arbitrary meshes, Allegra, elliptical cylinders and
  cones, stretched spheres and sheared objects. The worker writes planar
  triangle faces directly into the AP214 file. Instances share a representation
  at each mesh scale. Import all roots to include both solids and surfaces in
  mixed scenes.
- **Binary STL** uses the evaluated triangles and transformed face normals.
  Select millimetres on import because STL has no standard unit field.

`solids` and `surfaces` count objects. `triangles` counts exported facets across
all instances, excluding analytic solids. Zero-area triangles are skipped.
Mesh surfaces are exported as open shells, even for visually closed objects.
Neither format fuses intersections or repairs gaps. For manufacturing, check
the imported geometry, sew surfaces and resolve overlaps as needed. Selecting
only metal does not produce a single watertight casting.

## Round-trip checks

Run from `studio/` to include both large ring STEP imports.

```sh
TEST_CAD_RING=1 node_modules/.bin/tsx --test tests/cad.test.ts
```

The tests read STEP with OpenCascade and binary STL with Three.js. They compare
world bounds to the evaluated geometry within 0.00001 mm and check imported
solid validity or triangle counts. The default Allegra example produced these
results in both formats, with bounds rounded to four decimal places.

| Selection | Triangles | Minimum XYZ (mm) | Maximum XYZ (mm) |
| --- | ---: | --- | --- |
| All | 184,450 | −10.6184, −10.6354, −1.5648 | 10.6148, 10.4500, 1.5648 |
| Metal | 170,256 | −10.5150, −10.4646, −1.4437 | 10.5150, 10.4500, 1.4437 |
