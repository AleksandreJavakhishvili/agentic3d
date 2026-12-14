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
