#!/bin/bash
# Run on an ephemeral macOS runner, only after the unsigned build has completed.
set -euo pipefail
set +x
report="$RUNNER_TEMP/macos-signing.txt"
if [[ -z "${APPLE_CERTIFICATE:-}${APPLE_CERTIFICATE_PASSWORD:-}${APPLE_API_KEY_P8:-}${APPLE_API_KEY_ID:-}${APPLE_API_ISSUER:-}" ]]; then
  echo 'Ad hoc signed build. No Developer ID or notarization.' | tee "$report" >> "$GITHUB_STEP_SUMMARY"
  exit 0
fi
: "${APPLE_CERTIFICATE:?}" "${APPLE_CERTIFICATE_PASSWORD:?}" "${APPLE_API_KEY_P8:?}" "${APPLE_API_KEY_ID:?}" "${APPLE_API_ISSUER:?}"
umask 077
stage=$(mktemp -d)
kc="$stage/signing.keychain-db"
cleanup() {
  security delete-keychain "$kc" >/dev/null 2>&1 || true
  rm -r "$stage"
}
trap cleanup EXIT
printf '%s' "$APPLE_CERTIFICATE" | base64 -D > "$stage/signing.p12"
printf '%s' "$APPLE_API_KEY_P8" | base64 -D > "$stage/key.p8"
unset APPLE_CERTIFICATE APPLE_API_KEY_P8
password=$(openssl rand -hex 32)
security create-keychain -p "$password" "$kc"
security unlock-keychain -p "$password" "$kc"
security import "$stage/signing.p12" -k "$kc" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign >/dev/null
unset APPLE_CERTIFICATE_PASSWORD
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$kc" >/dev/null
identity=$(security find-identity -p codesigning -v "$kc" | awk '/Developer ID Application:/ {print $2}')
[[ "$identity" =~ ^[0-9A-Fa-f]{40}$ ]] || exit 1
sign() { codesign --force --timestamp --keychain "$kc" --sign "$identity" "$@"; }
notarize() {
  xcrun notarytool submit "$1" --key "$stage/key.p8" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --wait --output-format json > "$stage/result.json"
  [[ "$(plutil -extract status raw "$stage/result.json")" == Accepted ]]
  xcrun stapler staple "$2"
  xcrun stapler validate "$2"
}
mkdir "$stage/root"
name="$(node -p "require('./src-tauri/tauri.conf.json').productName").app"
app="$stage/root/$name"
ditto "src-tauri/target/release/bundle/macos/$name" "$app"
engine="$app/Contents/Resources/engine"
while IFS= read -r -d '' native; do sign --options runtime "$native"; done < <(find "$engine" \( -name '*.node' -o -name '*.dylib' \) -print0)
echo '<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>' > "$stage/node.plist"
sign --options runtime --entitlements "$stage/node.plist" "$engine/node"
sign --options runtime "$app"
codesign --verify --strict --deep "$app"
ditto -c -k --keepParent "$app" "$stage/application.zip"
notarize "$stage/application.zip" "$app"
spctl -a -t exec "$app"
ln -s /Applications "$stage/root/Applications"
images=(src-tauri/target/release/bundle/dmg/*.dmg)
[[ ${#images[@]} == 1 && -f "${images[0]}" ]]
hdiutil create -volname openFOLIO -fs HFS+ -srcfolder "$stage/root" -format UDZO "$stage/signed.dmg"
sign "$stage/signed.dmg"
notarize "$stage/signed.dmg" "$stage/signed.dmg"
codesign --verify --strict "$stage/signed.dmg"
hdiutil verify "$stage/signed.dmg"
mv "$stage/signed.dmg" "${images[0]}"
echo 'Developer ID signatures, notarization and stapling verified for app and DMG.' | tee "$report" >> "$GITHUB_STEP_SUMMARY"
