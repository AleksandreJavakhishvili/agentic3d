# Keyframed scenes

[The example scene](../examples/animation.json) lifts a copper vane as it spins once every four seconds. At one second the vane is 5.5 mm above the origin and has rotated 90° around Z.

Add an optional `animation` object to a scene. This track raises the vane over two seconds and holds it there.

```json
{
  "duration": 4,
  "tracks": [
    {
      "target": "parts.vane.position",
      "interpolation": "smoothstep",
      "keys": [
        { "time": 0, "value": [0, 0, 4] },
        { "time": 2, "value": [0, 0, 7] }
      ]
    }
  ]
}
```

## Targets and units

Replace `id` with an existing authored part or light name. For [prefabs](PREFABS.md#reusable-mechanisms), target a definition or placement by its authored path. Expanded object IDs are reserved for runtime references. A part can have a rotation track even if its base rotation is omitted.

| Target                                    | Absolute key value          |
| ----------------------------------------- | --------------------------- |
| `instances.id.position`, `prefabs.id.parts.local.position` | Local XYZ in mm |
| `instances.id.rotation`, `prefabs.id.parts.local.rotation` | Local XYZ Euler angles in degrees |
| `parts.id.position`, `lights.id.position` | XYZ in mm, Z up             |
| `parts.id.rotation`                       | XYZ Euler angles in degrees |
| `camera.eye`, `camera.target`             | XYZ in mm, Z up             |
| `camera.aperture`                         | 0 to 10,000 mm diameter     |
| `camera.focusDistance`                    | 0.001 to 40,000 mm along the camera axis |
| `camera.span`                             | 0.01 to 10,000 mm           |
| `lights.id.power`                         | 0 to 1,000,000              |
| `exposure`                                | −8 to +8 stops              |

All numbers must be finite. XYZ values have exactly three components, each between −10,000 and 10,000. Unknown fields and duplicate targets are rejected.

## Timing

- Set `duration` in seconds, greater than zero and at most 3,600. Key times increase strictly from within the inclusive range of zero to duration.
- Use 1–256 tracks with 1–1,024 keys each and at most 16,384 keys overall.
- By default, sample times clamp to the clip. Set `"loop": true` to wrap in both directions. The exact end wraps to zero. Match the final pose to the first for a seamless loop.
- Each track holds its first and last values outside its keyed interval. A single key holds a constant value. Untracked properties retain their authored values.

## Interpolation

Set `interpolation` on each track to control how scalar values and XYZ components change between consecutive keys. Each key takes its exact authored value at its timestamp.

- `linear` (default) changes at a constant rate within each interval.
- `step` holds the current value until the next key, then switches immediately.
- `bspline` blends up to four evenly spaced controls on a `parts.NAME.position` track. Supply at least two controls. The path passes through the endpoints and generally misses the interior controls. Position, velocity and acceleration are continuous across interior controls. Endpoint velocities may be nonzero and loop seams need separate checking. Use [waypoints](CHARACTERS.md#check-landings-and-moving-contacts) for precise placement checks.
- `smootherstep` gives zero velocity and acceleration at both ends of each interval using `u³(10 − 15u + 6u²)`. This is useful when [rigid links](CHARACTERS.md#animate-rigid-two-link-chains) approach straight extension.
- `smoothstep` eases in and out at every key. For a fraction `u` of the interval elapsed, the fraction of the change is `u²(3 − 2u)`.

The sampler rejects other modes and rejects `interpolation` on individual keys or the animation object.

For linear, smoothstep and smootherstep tracks, rotation uses the shorter arc on each axis for differences under 360°. From 350° to 10° the midpoint is 360°. Exactly 180° follows the signed difference. Differences of 360° or more preserve authored turns. To turn +270°, insert a 135° midpoint.

## TypeScript

Parse the animation with `animationSchema`. Call `validateAnimation(scene)` after loading or editing the scene to catch missing targets, including parts removed by an edit.

`sampleScene(scene, seconds)` returns an independent scene with the tracks preserved. It checks the animation and rejects nonfinite times and animated camera samples where the eye and target are less than 0.001 mm apart. A scene without animation returns an unchanged copy. Sampling requires no frame rate or previous frame.

## Reuse geometry across frames

`motionFrames(scene, times)` builds rest geometry once for the stream. [Cloth](PHYSICS.md#cloth-and-rigid-contact) and [contact fibers](MODELING.md#compressing-fibers-against-a-moving-box) produce updated vertex positions at each sampled pose. Treat mesh buffers, source assets, definitions and keyframes as read-only. Each frame has its own world matrices, camera and lights. For independent editable snapshots use `sampleScene` or freeze a pose. Starting another stream evaluates its own input, so editing a project cannot invalidate another stream's prepared geometry.

Try this four-second studio shot with a moving camera and key panel. The patch references the existing jade tea service and leaves the control meshes unchanged.

```sh
export AGENTIC3D_HOME=$(mktemp -d)
npm run -s open -- examples/subdivision.json >/dev/null
node -e 'console.log(JSON.stringify({base:2,label:"Studio arc",changes:require("./examples/jade-motion.json")}))' | npm run -s x edit - >/dev/null
npm run -s x movie '{"width":768,"height":576,"fps":24,"samples":16,"denoise":true,"toneMapping":"filmic"}'
npm run -s x export '{"motion":{"fps":24}}'
```

Revision 2 assumes a fresh isolated workspace. In an existing project use the revision returned by opening the scene. See the [frame benchmark](BENCHMARK.md#frame-preparation-and-lighting-search) for the measured workloads.
