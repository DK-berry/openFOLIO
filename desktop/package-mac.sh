#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
test -z "$(git status --porcelain)" || { echo "A clean checkout is required"; exit 1; }
OPENFOLIO_BUILD=$(git rev-parse HEAD)
export OPENFOLIO_BUILD
export RUSTFLAGS="--remap-path-prefix=$HOME=/build --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/toolchain"
npx tauri build --bundles app --ci
test -z "$(git status --porcelain)"
bundle=src-tauri/target/release/bundle
app="$bundle/macos/openFOLIO.app"
codesign --verify --strict --deep "$app"
grep -Fx "Build $OPENFOLIO_BUILD" "$app/Contents/Resources/NOTICES.txt"
node test/inspect.mjs "$app/Contents/MacOS/openfolio"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/root" "$stage/installed" "$stage/mount"
ditto --noextattr --noqtn "$app" "$stage/root/openFOLIO.app"
ln -s /Applications "$stage/root/Applications"
out="$bundle/dmg/openFOLIO_$(node -p "require('./package.json').version")_$(uname -m).dmg"
mkdir -p "$bundle/dmg"
hdiutil create -volname openFOLIO -fs HFS+ -srcfolder "$stage/root" -format UDZO "$stage/preview.dmg"
hdiutil verify "$stage/preview.dmg"
hdiutil attach -readonly -noautoopen -nobrowse -mountpoint "$stage/mount" "$stage/preview.dmg"
trap 'hdiutil detach "$stage/mount" && rm -rf "$stage"' EXIT
ditto "$stage/mount/openFOLIO.app" "$stage/installed/openFOLIO.app"
codesign --verify --strict --deep "$stage/installed/openFOLIO.app"
node test/smoke.mjs "$stage/installed/openFOLIO.app/Contents/MacOS/openfolio"
mv "$stage/preview.dmg" "$out"
shasum -a 256 "$out"
