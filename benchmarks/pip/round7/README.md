# Pip, round seven

Two isolated artists using the same model received the same [art brief](../prompt.txt), tool-specific setup instructions and an approximate 3,500-token script target. The Agentic3D artist was directed to the Compose guide. The Blender artist used prior API knowledge. Neither saw examples, assets, previews or feedback. The coordinator executed each submitted script once. Both succeeded without repairs.

| Blender 4.5.3 Cycles | Agentic3D |
| --- | --- |
| ![Blender](blender/result.png) | ![Agentic3D](agentic3d/result.png) |

Both used Metal, 1024 square, denoising and a 64-sample ceiling. Agentic3D used automatic exposure on its single trace. Artists chose their own geometry, lighting, camera and materials. This measures one-shot authoring including those choices. It cannot isolate renderer quality or establish superiority across tasks.

## Blind review

Two fresh AI reviewers each saw only the brief and an unlabeled pair. The first saw Blender on the left and the second saw it on the right. Both returned the same preferences.

| Criterion | Both chose | Evidence |
| --- | --- | --- |
| Expression | Blender | Clearer ears, brighter eyes and a confident smile |
| Grip | Agentic3D | Both paws visibly wrap around the envelope |
| Stance | Agentic3D | Outward foot and asymmetric pose |
| Lighting and materials | Blender | Softer shadows under the cap and cleaner highlights |
| Silhouette | Blender | Better separation of the bag and tail |
| Overall | Blender | More cohesive collectible finish |

Both tails read as tubes. Agentic3D also shows a blunt tip, distracting ear protrusions and uneven toe detail. Test sweep termination, occlusion and highlight noise separately on generic geometry before attributing these defects to the renderer.

The scripts measured 3,442 Agentic3D and 3,408 Blender tokens with tiktoken 0.12.0 o200k_base. [Artist usage](../../cost/README.md) includes context and tools. It excludes execution, review and coordination.

## Reproduce

From the repository root after building native Metal support, regenerate the comparison from the saved images with the last command alone. Omit --reveal for a blind review. The first two commands replace local benchmark outputs.

```sh
(cd benchmarks/pip/round7/agentic3d && node --import tsx make.ts)
(cd benchmarks/pip/round7/blender && blender --background --factory-startup --disable-autoexec --python-exit-code 1 --python make.py)
node --import tsx benchmarks/pip/round7/review.ts --reverse --reveal
```
