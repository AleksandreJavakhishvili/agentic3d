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
parser.add_argument("task", choices=["discovery", "fields"], default="discovery", nargs="?")
task = parser.parse_args().task
raw = subprocess.check_output(["node", str(Path(__file__).with_name(task + ".mjs"))])
report = {"encoding": encoding.name}
for name, messages in json.loads(raw).items():
    counts = [len(encoding.encode_ordinary(message)) for message in messages]
    report[name] = {"total": sum(counts)}
    if task == "fields":
        report[name]["requests"] = counts[::2]
        report[name]["responses"] = counts[1::2]
    else:
        report[name]["responses"] = counts
print(json.dumps(report, indent=2))
