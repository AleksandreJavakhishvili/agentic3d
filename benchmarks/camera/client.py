"""Exercise the embedded client on the larger successful delivery."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent
binary = Path(sys.argv[1]).resolve()
record = json.loads((root / "results.json").read_text())[-1]
with tempfile.TemporaryDirectory() as home:
    os.environ.update(AGENTIC3D_HOME=home, AGENTIC3D_BIN=str(binary))
    module = Path(home) / "author.py"
    module.write_bytes(subprocess.check_output([binary, "init", "python"]))
    sys.path.insert(0, home)
    import author

    for base, stage in enumerate(["first", "revised"], 1):
        source = json.loads((root / "agentic3d-2" / (stage + ".json")).read_text())
        scene = author.assembly(source["name"], camera=source["camera"],
                                lights=source["lights"], exposure=source["exposure"])
        for name, finish in source["materials"].items():
            author.finish(scene, name, **finish)
        for name, part in source["parts"].items():
            if part["shape"] == "procedural":
                assert part.pop("asset").removeprefix("shapes.") == name
                part["shape"] = source["shapes"][name]
                if part["shape"].get("size") == part.get("dimensions"):
                    del part["dimensions"]
            author.part(scene, name, **part)
        receipt = author.save(scene, base, width=512, height=512, samples=32,
                              sampler="paired", denoise="studio")
        assert receipt["revision"] == base + 1 and "scene" not in receipt
        for filename, key in [("render.png", "png"), ("model.glb", "glb")]:
            data = Path(receipt["manifest"]).with_name(filename).read_bytes()
            assert hashlib.sha256(data).hexdigest() == record[stage][key], filename
        print(stage, len(scene["parts"]), "parts matched both hashes")

    scene["shapes"]["badRim"] = dict(kind="lathe", profile=[[1, 0], [2, 0], [2, 1]])
    try:
        author.save(scene, 3)
    except ValueError as error:
        assert "shapes.badRim" in str(error) and "UpperDeck" not in str(error)
        print("validation error bytes", len(str(error).encode()))
    else:
        raise AssertionError("Invalid shape accepted")
    assert author.call("inspect", select=[])["revision"] == 3
