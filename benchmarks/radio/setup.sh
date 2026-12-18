#!/bin/sh
set -eu
for mode in direct client client direct; do
  home=$(mktemp -d /tmp/radio.XXXXXXXX)
  cp examples/assembly.json "$home/example.json"
  printf '#!/bin/sh\nexport AGENTIC3D_HOME="%s"\nexec "%s" "$@"\n' "$home" "$PWD/native-agent/target/release/agentic3d" > "$home/studio"
  chmod 700 "$home/studio"
  echo "$mode $home"
done
