# Working in Exploratium

Use the command layer for scene work. Editing TypeScript is only necessary for new capabilities. No GUI automation required.

## Scene workflow

1. Run `npm run -s x inspect` or MCP inspect. Keep the returned revision. Read generators for parameter limits and objects for per-instance bounds. All coordinates use millimetres, Z up.
2. Render a small test with temporary changes. Compare the actual PNG and exposure metrics. Pin revision when comparing candidates. A render never commits changes.
3. Apply the selected changes with edit and a descriptive label. Set base to the revision you inspected. On conflict, inspect again, review the difference, and merge intentionally.
4. Run export for scene.json and model.glb. For the editable Blender scene request a render with blend set to true.
5. To recover, use history and restore. Restore creates a new revision. Prior renders remain available under their source revision through renders.

The CLI uses the same tool names and argument objects as MCP. Use `npm run -s x help` for generated JSON schemas. Pass a single dash as the argument to read JSON from stdin. CLI errors go to stderr and return a nonzero status. MCP failures return isError.

### Example on a new project

```sh
npm run -s x generators
npm run -s x render '{"revision":1,"label":"Cool key","width":480,"height":360,"samples":8,"changes":{"materials":{"stone":{"color":"#bce4ff"}},"lights":{"key":{"power":1730}}}}'
npm run -s x renders '{"revision":1,"includeScene":true}'
npm run -s x edit '{"base":1,"label":"Cool key","changes":{"materials":{"stone":{"color":"#bce4ff"}},"lights":{"key":{"power":1730}}}}'
npm run -s x history
npm run -s x restore '{"base":2,"revision":1,"label":"Restore original"}'
```

For independent scenes, use replace with the complete scene object, base and label. The local shortcut `npm run open -- examples/assembly.json` takes the current revision as its base. Use a separate EXPLORATIUM_HOME when experimenting. Agents can also use replace with a scene returned by renders to commit a candidate.

### Assembly

Create a scene with generator assembly, empty parameters and at least one named part. Parts may also be added to generated models. Use box, cylinder, cone or sphere. Set dimensions as full XYZ extents, position as XYZ coordinates and optional rotation as XYZ Euler angles in degrees. Cylinder and cone axes are Z. Edit merges by part name. A null part removes it. Generated instances are controlled by generator parameters. Use replace to change generators or remove materials or lights.

### Code changes

Keep business logic in the shared command layer. Declare schemas once and derive TypeScript types. Keep generator logic out of the renderer and viewer. Keep agent decisions outside the engine. Never hand-edit the SQLite store. Update docs/STATUS.md and relevant decisions when behavior changes.

```sh
npm run build
npm test
TEST_CYCLES=1 npm test
npm run review
```

The last command launches installed Chrome headlessly against the running local viewer with the color study loaded. Screenshots go to .local/review. The Cycles test starts a real MCP subprocess with an isolated temporary store. Default tests require no Blender install.
