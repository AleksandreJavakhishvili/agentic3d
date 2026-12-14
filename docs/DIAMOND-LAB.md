# Diamond Lab

From the repository root, run `npm run diamond` to generate `../Diamond Lab.html` and `../Ring Lab.html` from the seeded Allegra revision. Pick two candidates and press Play to rotate the lights together. Select Ray map to compare the corresponding loose stones face-up. Scene JSON downloads the starting pose at 0°. The HTML embeds the images and scene data, so it works offline.

The engine supplies procedural shapes, panel rotation, scene evaluation and native rendering. The module in `src/diamond/` supplies faceting, measurement, parameter sweeps and review. The game runtime needs no lab command or report code.

## Agent workflow

[Portable optics](PORTABLE.md) supports native Rust, WebAssembly and TypeScript. Set `optics` for ray tracing independently of the image renderer.

The CLI, MCP and TypeScript SDK expose the same two read-only commands. Each accepts a revision. Pin the same revision for screening and rendering. The default search tests 125 round designs. A custom grid can have up to 4,096 designs and 4.2 million primary rays.

```sh
npm run -s x diamond_search '{"revision":1,"cuts":["round","oval"],"tables":[0.55,0.57],"crowns":[33,35],"pavilions":[39,41],"size":64,"limit":4}'
npm run -s x diamond_lab '{"revision":1,"cuts":[{"cut":"pear"},{"cut":"emerald"}],"rigs":["studio","strip","pin"],"color":"#bce4ff","steps":8,"size":384,"samples":96}'
npm run -s x diamond_lab '{"revision":1,"view":"ring","rigs":["scene","strip"],"cuts":[{"tableRatio":0.57},{"tableRatio":0.57,"pavilionAngle":42}]}'
```

For an automated shortlist, use the following with an open Studio SDK client.

```ts
const search = await studio.call('diamond_search', { revision: 1, limit: 4 })
const study = await studio.call('diamond_lab', {
  revision: search.revision,
  cuts: search.cuts,
  rigs: ['studio', 'pin'],
  steps: 12,
})
console.log(study.html, study.items)
```

Each export directory contains index.html, study.json, scene JSON, maps and numbered PNG frames. Paths in the manifest are relative to that directory. The first successful render determines the backend for the study. Set backend to cpu or metal to force a specific implementation. Compare runs on the same backend since their environment and glass shading differ. The render budget is 32 million output pixels and 12 billion pixel samples per study.

## Geometry and lighting

- Loose studies generate a 5 mm stone measured along its longest girdle diameter. Choose round, oval, pear, cushion, princess or emerald. These are procedural design families. Their facet layouts are approximations.
- Table ratio ranges from 0.53 to 0.61, crown angle from 28° to 40° and pavilion angle from 38° to 44°. Defaults are 0.57, 34.5° and 40.75°. For fancy shapes the angles control reference slopes along the short axis. Individual facets can have different slopes.
- The generated scene uses a diamond procedural shape. As with other procedural parts, dimensions specify the final bounding box. When changing a cut, regenerate the dimensions with the lab to preserve the slopes. Uniform rescaling preserves angles.
- Ring mode keeps the eternity-band setting and changes the round stones together. Existing shank and prong geometry stays fixed. Check seating and clearances independently before fabrication.
- Studio uses broad panels, strip uses narrow reflections and pin uses small bright sources. Scene uses the revision's own lights and environment. Each step rotates positions, targets and environment around world Z with the camera fixed. The study inherits exposure and a glass material named stone when present, with defaults of 2.417 IOR and 0.035 dispersion. Color is an RGB tint. Dispersion is approximate.

## Interpreting results

Search orders designs by the fraction of face-up sample rays exiting upward. Ties favor fewer unresolved rays. Coarse grids can miss small features, so rerun finalists at higher resolution. This metric alone cannot predict appearance or grade a stone.

The independent ray map traces one refracted path per hit with total internal reflection and at most 32 internal encounters. Cyan means upper exit, orange means lower or horizontal exit and purple marks unresolved paths. It excludes the setting, illumination, absorption, partial Fresnel reflection and spectral splitting. It does not measure returned energy or reproduce a calibrated ASET instrument.

Sparkle measures mean absolute change in displayed luminance between successive frames including wraparound. It includes the entire image, so metal, shadows, sampling noise and framing affect it. Compare at matching exposure, framing, angle step, samples and backend. Use the rendered sequence to judge whether a higher score looks better.
