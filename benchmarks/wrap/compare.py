# /// script
# requires-python = ">=3.10"
# dependencies = ["tiktoken==0.12.0"]
# ///
"""Compare equivalent edits using the same original body and the same renderer."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tiktoken

here = Path(__file__).resolve().parent
binary = os.environ.get(
    "AGENTIC3D_REPLAY", here.parents[1] / "native-agent/target/release/agentic3d"
)
encoder = tiktoken.get_encoding("o200k_base")
deliver = dict(width=512, height=512, samples=32, sampler="paired", denoise="studio")


def compact(request):
    return json.dumps(request, separators=(",", ":"))


def run(tool, request):
    result = subprocess.run(
        [binary, tool, "-"], input=compact(request), text=True, capture_output=True
    )
    if result.returncode:
        raise RuntimeError(result.stderr)
    return json.loads(result.stdout)


rows = []
for i, offsets, width, thickness, degrees, material in [
    (1, [-6, 6], 4, 0.24, 60, "Porcelain"),
    (2, [-20.5, -13.5], 4.2, 0.48, 90, "porcelain"),
]:
    root = here.parent / "rover" / f"agentic3d-{i}"
    first, revised = [
        json.loads((root / (name + ".json")).read_text())
        for name in ("first", "revised")
    ]
    color = revised["parts"]["Helmet"]["material"]
    additions = {k: v for k, v in revised["parts"].items() if k not in first["parts"]}
    bands = {
        k: dict(
            shape="wrap",
            parent="Helmet",
            along="y",
            material=material,
            width=width,
            thickness=thickness,
            degrees=degrees,
            offset=x,
        )
        for k, x in zip(["Left", "Right"], offsets)
    }
    with tempfile.TemporaryDirectory() as home:
        os.environ["AGENTIC3D_HOME"] = home
        run("replace", dict(base=1, label="First", scene=first))
        for method, parts in [("boxes", additions), ("wrap", bands)]:
            changes = dict(
                materials={color: revised["materials"][color]},
                parts=dict(Helmet=dict(material=color), **parts),
            )
            request = dict(base=2, label="Revise", changes=changes, deliver=deliver)
            if method == "wrap":
                run("restore", dict(base=3, label="Undo", revision=2))
                request["base"] = 4
            receipt = run("edit", request)
            folder = Path(receipt["manifest"]).parent
            if method == "boxes":
                assert (folder / "render.png").read_bytes() == (
                    root / "revised.png"
                ).read_bytes()
            else:
                shutil.copyfile(folder / "render.png", here / f"{i}.png")
                (here / f"{i}.json").write_text(json.dumps(changes, indent=2) + "\n")
            rows.append(
                dict(
                    pair=i,
                    method=method,
                    parts=len(parts),
                    tokens=len(encoder.encode_ordinary(compact(request))),
                    glbBytes=(folder / "model.glb").stat().st_size,
                )
            )
print(json.dumps(rows, indent=2))
