# Character authoring

Use the shared builders in `src/characters` for anatomy. Keep proportions, pose, clothing, face and presentation in the model file. [Ringside](../examples/ringside-model.ts) builds two fighters with different poses from the same functions.

## Build a static arm

Call `character_arm` from the CLI, MCP or SDK. Use the revision from `inspect`, a fresh name and a material in the current project. This example assumes a project with a clay material such as [Twin wedges](../examples/mesh.json).

```ts
const { revision: base } = await studio.call('inspect', { select: [] })
const result = await studio.call('character_arm', {
  base, label: 'Reach', name: 'reach', material: 'clay',
  shoulder: [0, 0, 300], elbow: [0, 0, 0], wrist: [270, 0, 20],
  girth: 1, resolution: 80,
})
console.log(result.revision, result.components, result.audit.edges)
```

Coordinates are world XYZ in mm. Shoulder to elbow sets the scale. This stylized adult profile requires a forearm longer than 41/60 of the upper arm. Girth scales transverse dimensions. Resolution sets grid cells across the longest axis. A successful edit saves one part plus six source meshes and their placements in an editable fusion recipe. To try another pose, restore the original revision and rebuild with new landmarks. The command does not attach a hand or create a skeleton.

## Assemble a torso and limbs

Use the SDK for a continuous upper body. Start with empty parts, assets and shapes dictionaries. Pass them to `characterSculpt` with a unique prefix, an optional origin in mm, scale in mm per local unit and optional X mirroring. Use `space` for local frames with yaw, pitch and roll in radians.

- `sculptTorso` accepts body and neck frames, skin material, breadth and definition. It returns four part IDs.
- `sculptArm` accepts local shoulder, elbow and wrist points with a nominal upper arm length of 60. It returns six IDs and upper and distal frames for details or cuffs. Positive wristInset shortens the surface under clothing.
- `characterSkin` takes a scene and groups of up to 16 closed parts each. Set smooth in mm. Combine both arms and the torso in one group. Keep accessories separate. Disjoint results and degenerate triangles fail construction. Inspect tight bends visually because nearby surfaces can merge unintentionally.

These are TypeScript authoring tools. Fusion samples a static surface and retains the construction geometry. It does not simulate muscle movement or provide live skeletal skinning.

Run `node --import tsx examples/ringside.ts` to rebuild the offline example. Run `node --import tsx --test tests/characters.test.ts` to check a separate pose, mirroring, persistence and invalid edits.
