# Reusable assemblies

A prefab is a named group of parts and optional rigid bodies. This fragment adds two bumpers to a scene with materials `rim` and `brass`. Merge any existing physics bodies into the map.

```json
{
  "prefabs": {
    "bumper": {
      "parts": {
        "core": { "shape": "sphere", "dimensions": [12, 12, 12], "position": [0, 0, 6], "material": "rim" }
      },
      "bodies": { "core": { "type": "fixed", "shape": "sphere", "restitution": 0.8 } }
    }
  },
  "instances": {
    "west": { "prefab": "bumper", "position": [-20, 0, 0] },
    "east": { "prefab": "bumper", "position": [20, 0, 0], "materials": { "core": "brass" } }
  },
  "physics": { "backend": "native", "bodies": {} }
}
```

Reference `west_core` and `east_core` in game rules. IDs join the instance and local part names with an underscore. Each expanded ID must be unique and fit 64 characters. The 512-part scene budget includes every placement.

Positions use millimetres. Optional instance rotation uses XYZ degrees around the prefab origin. Parent references inside the prefab are local. As with ordinary parts, parenting sets the initial pose only. Rigid bodies move independently and initial velocities use world axes. A scene using prefab bodies needs a physics configuration, even when the direct bodies map is empty.

The scene keeps its definitions and placements across save and reload. Use `edit` with `changes.instances.west.position` to move one placement. Replace a complete definition under `changes.prefabs.bumper` to change both. Set an instance or definition to null to remove it. Remove dangling references in the same edit.

## Reusable mechanisms

[Resonance](../examples/resonance.json) places five copies of one chime. Each copy has a kinematic pin, a dynamic bob, a cord and a spring. The shared position track moves all pins in their local X direction. Alternating placements rotate 180 degrees so neighboring pins travel in opposite directions.

Inside a definition, spring endpoints refer to local bodies and the optional visual refers to a local part. A placement named `iris` expands `wire` into `iris_wire`, connecting `iris_pin` and `iris_bob` with `iris_cord`. Read the load under `springLoads.iris_wire`. Use scene-level springs with expanded body IDs to connect separate placements. Duplicate expanded spring IDs fail validation.

A track on `prefabs.chime.parts.pin.position` applies to every copy. A track on `instances.left_arm.rotation` rotates only that placement about its origin. The placement transform applies after local transforms and parenting. For combined animation and physics, drive kinematic bodies and leave fixed and dynamic bodies outside animated parent chains. In a mixed mechanism animate its kinematic part directly. Freezing simulated motion converts copies and stretched connectors into editable world-space parts.
