#!/bin/sh
set -eu
: "${BLENDER:?Set BLENDER to the absolute path of the Blender binary}"
for mode in agentic3d blender blender agentic3d; do
  home=$(mktemp -d /tmp/songbird.XXXXXXXX)
  if [ "$mode" = blender ]; then
    printf '#!/bin/sh\nexec "%s" -b --factory-startup --disable-autoexec --python-exit-code 1 --python "$1"\n' "$BLENDER" > "$home/studio"
  else
    cp examples/assembly.json "$home/example.json"
    printf '#!/bin/sh\nexport AGENTIC3D_HOME="%s"\nexec "%s" "$@"\n' "$home" "$PWD/native-agent/target/release/agentic3d" > "$home/studio"
  fi
  chmod 700 "$home/studio"
  echo "$mode $home"
done
