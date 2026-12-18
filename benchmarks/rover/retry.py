"""Measure a Python error transcript for the same invalid scene over argv and stdin."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent
binary = Path(sys.argv[1]).resolve()
camera = os.environ.get("RETRY_CAMERA") == "1"
expected = b"shapes.badRim" if camera else b"parts.AftLeftTire.asset"
marker = b"UpperDeck" if camera else b"Porcelain"
if len(sys.argv) > 2:
    if camera:
        scene = json.loads((root.parent / "camera/agentic3d-2/first.json").read_text())
        scene["shapes"]["badRim"] = dict(kind="lathe", profile=[[1, 0], [2, 0], [2, 1]])
    else:
        scene = json.loads((root / "agentic3d-1/first.json").read_text())
        for part in scene["parts"].values():
            if part["shape"] == "procedural":
                part["asset"] = "shapes." + part["asset"]
    payload = json.dumps(dict(base=1, label="Retry", scene=scene), separators=(",", ":"))
    command = [binary, "replace"]
    if sys.argv[2] == "argv":
        subprocess.run([*command, payload], check=True)
    else:
        subprocess.run([*command, "-"], input=payload, text=True, check=True)
else:
    for mode in ("argv", "stdin"):
        with tempfile.TemporaryDirectory() as home:
            trial = subprocess.run(
                [sys.executable, __file__, binary, mode],
                env=dict(os.environ, AGENTIC3D_HOME=home),
                capture_output=True,
            )
            assert trial.returncode and expected in trial.stderr
            assert (marker in trial.stderr) == (mode == "argv")
            print(mode, len(trial.stderr), trial.stderr.splitlines()[0].decode())
