# /// script
# requires-python = ">=3.10"
# dependencies = ["tiktoken==0.12.0"]
# ///
"""Count serialized discovery responses separately from model usage."""
import json
from pathlib import Path
import subprocess

import tiktoken

encoding = tiktoken.get_encoding("o200k_base")
raw = subprocess.check_output(["node", str(Path(__file__).with_suffix(".mjs"))])
report = {"encoding": encoding.name}
for name, messages in json.loads(raw).items():
    counts = [len(encoding.encode_ordinary(message)) for message in messages]
    report[name] = {"responses": counts, "total": sum(counts)}
print(json.dumps(report, indent=2))
