"""Thin Python client for the native CLI. Set AGENTIC3D_BIN or pass cli=."""
import json
import os
import subprocess


def call(tool, *, cli=None, **request):
    """Send a single JSON request without embedding the scene in argv."""
    executable = cli or os.environ.get("AGENTIC3D_BIN", "agentic3d")
    result = subprocess.run(
        [executable, tool, "-"], input=json.dumps(request, allow_nan=False),
        capture_output=True, encoding="utf-8"
    )
    if result.returncode:
        raise ValueError(result.stderr.strip() or f"{tool} exited {result.returncode}")
    return json.loads(result.stdout)


def assembly(name, *, camera, lights, exposure=0):
    return dict(version=1, name=name, generator="assembly", parameters={},
                camera=camera, lights=lights, exposure=exposure,
                materials={}, shapes={}, parts={})


def finish(scene, name, color, roughness, kind="metal", **properties):
    scene["materials"][name] = dict(kind=kind, color=color, roughness=roughness, **properties)
    return name


def part(scene, name, shape, material, position, dimensions=None, **properties):
    """Use a primitive name or a procedural shape dict. Keep names unique."""
    if name in scene["parts"]:
        raise ValueError(f"Duplicate part {name}")
    item = dict(material=material, position=position, **properties)
    if dimensions is not None:
        item["dimensions"] = dimensions
    if isinstance(shape, dict):
        if name in scene["shapes"] or "asset" in item:
            raise ValueError(f"Ambiguous shape for {name}")
        scene["shapes"][name] = shape
        item.update(shape="procedural", asset=name)
    else:
        item["shape"] = shape
    scene["parts"][name] = item
    return name


def save(scene, base, *, cli=None, label=None, **delivery):
    """Commit against an explicit revision and return the compact delivery receipt."""
    return call("replace", cli=cli, scene=scene, base=base, select=[],
                label=label or scene["name"], deliver=delivery or {"preview": True})
