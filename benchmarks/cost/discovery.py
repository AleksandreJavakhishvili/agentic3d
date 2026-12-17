# /// script
# requires-python = ">=3.10"
# dependencies = ["tiktoken==0.12.0"]
# ///
"""Count serialized benchmark messages separately from model usage."""
import argparse
import json
from pathlib import Path
import subprocess

import tiktoken

encoding = tiktoken.get_encoding("o200k_base")
parser = argparse.ArgumentParser()
parser.add_argument("task", choices=["discovery", "fields", "terrain", "replay", "fibers", "grip", "lighting", "revision", "bundle", "meters", "variants", "rigs", "shortlist", "pick", "bands", "loft", "panel", "library", "game", "shapes"], default="discovery", nargs="?")
task = parser.parse_args().task
directory = Path(__file__).resolve().parent
command = ["node", str(directory / (task + ".mjs"))]
if task in ("fibers", "grip"):
    script = "review" if task == "fibers" else "grip"
    command = ["node", "--import", "tsx", f"benchmarks/fibers/{script}.ts", "--messages"]
raw = subprocess.check_output(command, cwd=directory.parent.parent)
report = {"encoding": encoding.name}
for name, messages in json.loads(raw).items():
    counts = [len(encoding.encode_ordinary(message)) for message in messages]
    report[name] = {"total": sum(counts)}
    if task in ("fields", "terrain", "lighting", "replay", "revision", "bundle", "meters", "variants", "rigs", "shortlist", "pick", "bands", "loft", "panel", "library", "game", "shapes"):
        report[name]["requests"] = counts[::2]
        report[name]["responses"] = counts[1::2]
    else:
        report[name]["responses"] = counts
print(json.dumps(report, indent=2))
