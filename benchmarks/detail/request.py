# /// script
# requires-python = ">=3.10"
# dependencies = ["tiktoken==0.12.0"]
# ///
"""Compare render argument and focused CLI help costs with the previous binary."""
import json
import subprocess
import sys
import tempfile
import os
from pathlib import Path

import tiktoken

encoding = tiktoken.get_encoding("o200k_base")
explicit = dict(width=320, height=240, samples=16, sampler="paired", denoise="smooth")
short = dict(preview=True)


def count(text):
    return len(encoding.encode_ordinary(text.strip()))


def measure(binary, options):
    with tempfile.TemporaryDirectory() as home:
        def run(*args):
            return subprocess.check_output(
                [binary, *args], env=dict(os.environ, AGENTIC3D_HOME=home), text=True
            )

        help_tokens = count(run("help", "render"))
        request = json.dumps(options, separators=(",", ":"))
        result = json.loads(run("render", request))
        assert all(result[k] == v for k, v in explicit.items())
        return dict(help=help_tokens, arguments=count(request)), Path(result["png"]).read_bytes()


before, first = measure(sys.argv[1], {k: v for k, v in explicit.items() if k != "samples"})
after, second = measure(sys.argv[2], short)
assert first == second
print(json.dumps(dict(before=before, after=after, identicalPng=True), indent=2))
