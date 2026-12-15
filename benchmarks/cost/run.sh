#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
: "${BLENDER:?Supply an absolute path to the Blender executable}"
out=$(mktemp -d)
export AGENTIC3D_HOME="$out"
echo "Comparison files in $out" >&2
if [ "${1:-}" = "coupe" ]; then
  node --import tsx examples/loft-coupe.ts "$out" 64
elif [ "${1:-}" = "ringside" ]; then
  node --import tsx benchmarks/cost/ringside.ts "$out"
fi
if [ -f "$out/scene.json" ]; then
  export COMPARISON_SCENE="$out/scene.json"
fi
node --import tsx benchmarks/cost/native.ts "$out"
for backend in metal cpu; do
  "$BLENDER" --background --factory-startup --disable-autoexec --python-exit-code 1 \
    --python benchmarks/cost/cycles.py -- "$out" "$backend" 3 > "$out/$backend.log" 2>&1 || {
      tail -15 "$out/$backend.log" >&2
      exit 1
    }
done
node --import tsx benchmarks/cost/report.ts "$out"
