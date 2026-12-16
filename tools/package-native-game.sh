#!/bin/bash
# Build a local, ad-hoc signed macOS game using the optional Rust desktop host.
set -euo pipefail
feature=desktop
if [[ ${1:-} == --gpu ]]; then
    feature=gpu
    shift
fi
revision=
if [[ ${1:-} == --revision ]]; then
    shift
    revision=${1:-}
    [[ $revision =~ ^[1-9][0-9]*$ ]] || { echo 'Expected positive revision' >&2; exit 1; }
fi
if [[ $(uname -s) != Darwin || $# != 2 || "$2" != *.app ]]; then
    echo 'Usage on macOS: tools/package-native-game.sh [--gpu] (SCENE.json | --revision ID) OUTPUT.app' >&2
    exit 1
fi
root=$(cd "$(dirname "$0")/.." && pwd)
scene=$1
out=$2
if [[ -e "$out" || -L "$out" ]]; then
    echo "Destination already exists: $out" >&2
    exit 1
fi
tmp=$(mktemp -d "$(dirname "$out")/.game.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
app="$tmp/Game.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
bin="$app/Contents/MacOS/Player"
cargo build --locked --release --manifest-path "$root/native-agent/Cargo.toml" --features "$feature" --target-dir "$root/native-agent/target"
cp "$root/native-agent/target/release/agentic3d" "$bin"
if [[ -n $revision ]]; then
    "$bin" inspect "{\"revision\":$revision}" | jq -e '.scene' > "$app/Contents/Resources/game.json"
else
    cp "$scene" "$app/Contents/Resources/game.json"
fi
jq '{scene:.,inputs:[{x:0,y:0,ticks:1}]}' "$app/Contents/Resources/game.json" | "$bin" replay_game - >/dev/null
id=$(shasum -a 256 "$app/Contents/Resources/game.json" | cut -c1-16)
plist="$app/Contents/Info.plist"
plutil -create xml1 "$plist"
plutil -insert CFBundleIdentifier -string "local.agentic3d.game.$id" "$plist"
plutil -insert CFBundleExecutable -string Player "$plist"
plutil -insert CFBundlePackageType -string APPL "$plist"
plutil -insert CFBundleVersion -string 1 "$plist"
plutil -insert CFBundleName -string "$(jq -r .name "$app/Contents/Resources/game.json")" "$plist"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
mv "$app" "$out"
echo "$out"
