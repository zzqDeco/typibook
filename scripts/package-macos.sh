#!/usr/bin/env bash
set -euo pipefail

VERSION="${1:?usage: package-macos.sh <vX.Y.Z> <APP_BUNDLE_PATH> <OUT_DIR> [ARCH]}"
INPUT_APP_PATH="${2:?usage: package-macos.sh <vX.Y.Z> <APP_BUNDLE_PATH> <OUT_DIR> [ARCH]}"
OUT_DIR_RAW="${3:?usage: package-macos.sh <vX.Y.Z> <APP_BUNDLE_PATH> <OUT_DIR> [ARCH]}"

DEFAULT_ARCH="$(uname -m)"
if [[ "$DEFAULT_ARCH" == "x86_64" ]]; then
    DEFAULT_ARCH="x64"
fi
ARCH="${4:-${TYPIBOOK_MACOS_ARCH:-$DEFAULT_ARCH}}"
SHORT_VER="${VERSION#v}"

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_ENTITLEMENTS="$ROOT_DIR/apps/desktop/src-tauri/entitlements.app.plist"
SIDECAR_ENTITLEMENTS="$ROOT_DIR/apps/desktop/src-tauri/entitlements.sidecar.plist"

[[ -d "$INPUT_APP_PATH" ]] || { echo "App bundle not found: $INPUT_APP_PATH" >&2; exit 1; }
INPUT_APP_ABS="$(cd "$(dirname "$INPUT_APP_PATH")" && pwd)/$(basename "$INPUT_APP_PATH")"
mkdir -p "$OUT_DIR_RAW"
OUT_DIR="$(cd "$OUT_DIR_RAW" && pwd)"

WORK_DIR="$(mktemp -d /tmp/typibook-pkg-XXXXXX)"
trap 'rm -rf "$WORK_DIR"' EXIT

APP_DIR="$WORK_DIR/Typibook.app"
/usr/bin/ditto "$INPUT_APP_ABS" "$APP_DIR"
/usr/bin/xattr -cr "$APP_DIR"

# 1. Resolve Developer ID Application signing identity (or ad-hoc fallback)
SIGNING_ID="${APPLE_SIGNING_IDENTITY:-}"
if [[ -z "$SIGNING_ID" && "${TYPIBOOK_AUTO_SIGN:-0}" == "1" ]]; then
    SIGNING_ID="$(security find-identity -v -p codesigning 2>/dev/null \
        | grep -o '"Developer ID Application: [^"]*"' \
        | head -n1 \
        | tr -d '"' || true)"
fi

if [[ -n "$SIGNING_ID" ]]; then
    echo "Signing Typibook.app inside-out with Hardened Runtime ($SIGNING_ID)..."

    if [[ -d "$APP_DIR/Contents/Frameworks" ]]; then
        while IFS= read -r -d '' fw; do
            /usr/bin/codesign --force --options runtime --timestamp \
                --sign "$SIGNING_ID" "$fw"
        done < <(find "$APP_DIR/Contents/Frameworks" -maxdepth 2 \( -name "*.dylib" -o -name "*.framework" \) -print0)
    fi

    /usr/bin/codesign --force --options runtime --timestamp \
        --identifier "com.typibook.desktop.engine" \
        --entitlements "$SIDECAR_ENTITLEMENTS" \
        --sign "$SIGNING_ID" \
        "$APP_DIR/Contents/MacOS/typibook-engine"

    /usr/bin/codesign --force --options runtime --timestamp \
        --entitlements "$APP_ENTITLEMENTS" \
        --sign "$SIGNING_ID" \
        "$APP_DIR/Contents/MacOS/typibook-desktop"

    /usr/bin/codesign --force --options runtime --timestamp \
        --entitlements "$APP_ENTITLEMENTS" \
        --sign "$SIGNING_ID" \
        "$APP_DIR"

    /usr/bin/codesign --verify --deep --strict --verbose=2 "$APP_DIR"
else
    echo "Notice: APPLE_SIGNING_IDENTITY not set; using ad-hoc codesign (-)"
    /usr/bin/codesign --force --deep --sign - "$APP_DIR"
fi

# 2. Post-sign Hardened Runtime smoke verification
echo "Running post-sign Hardened Runtime smoke test..."
"$APP_DIR/Contents/MacOS/typibook-desktop" --version
"$APP_DIR/Contents/MacOS/typibook-engine" --version
bun -e '
const engineBin = process.argv[1];
const expectedVer = process.argv[2];
const token = "signed-smoke-token-" + crypto.randomUUID();
const proc = Bun.spawn(
  [engineBin, "serve", "--host", "127.0.0.1", "--port", "0", "--desktop-sidecar"],
  { env: { ...process.env, TYPIBOOK_AUTH_TOKEN: token }, stdin: "pipe", stdout: "pipe", stderr: "pipe" }
);
const reader = proc.stdout.getReader();
const decoder = new TextDecoder();
let buf = "";
let readyJson = "";
while (!readyJson) {
  const { value, done } = await reader.read();
  if (done) throw new Error("Signed typibook-engine closed stdout before TYPIBOOK_SIDECAR_READY");
  buf += decoder.decode(value, { stream: true });
  for (const line of buf.split("\n")) {
    if (line.startsWith("TYPIBOOK_SIDECAR_READY ")) {
      readyJson = line.slice("TYPIBOOK_SIDECAR_READY ".length).trim();
      break;
    }
  }
}
const { url } = JSON.parse(readyJson);
const unauth = await fetch(`${url}/api/v1/health`);
if (unauth.status !== 401) throw new Error(`Expected 401 without Bearer token, got ${unauth.status}`);
const auth = await fetch(`${url}/api/v1/health`, { headers: { Authorization: `Bearer ${token}` } });
if (auth.status !== 200) throw new Error(`Expected 200 with Bearer token, got ${auth.status}`);
const health = await auth.json();
if (health.version !== expectedVer) throw new Error(`Expected version ${expectedVer}, got ${health.version}`);
proc.stdin.end();
const exitCode = await proc.exited;
if (exitCode !== 0) throw new Error(`Expected exit code 0 on stdin EOF, got ${exitCode}`);
console.log(JSON.stringify({ signedSidecarSmokeOk: true, version: health.version, exitCode }));
' "$APP_DIR/Contents/MacOS/typibook-engine" "$SHORT_VER"

# 3. Build compressed UDZO DMG installer
DMG_STAGE="$WORK_DIR/dmg"
mkdir -p "$DMG_STAGE"
/usr/bin/ditto "$APP_DIR" "$DMG_STAGE/Typibook.app"
ln -s /Applications "$DMG_STAGE/Applications"
DMG_NAME="Typibook-${VERSION}-macos-${ARCH}.dmg"
/usr/bin/hdiutil create \
    -volname "Typibook ${VERSION}" \
    -srcfolder "$DMG_STAGE" \
    -ov \
    -format UDZO \
    "$OUT_DIR/$DMG_NAME" >/dev/null

# 4. Sign, submit for Apple Notarization, and staple both DMG and .app
if [[ -n "$SIGNING_ID" ]]; then
    /usr/bin/codesign --force --timestamp --sign "$SIGNING_ID" "$OUT_DIR/$DMG_NAME"

    NOTARIZED=0
    NOTARY_OUT="$WORK_DIR/notary-submit.txt"
    if [[ -n "${APPLE_NOTARY_PROFILE:-}" ]]; then
        echo "Submitting $DMG_NAME for Apple Notarization via Keychain profile '$APPLE_NOTARY_PROFILE'..."
        xcrun notarytool submit "$OUT_DIR/$DMG_NAME" \
            --keychain-profile "$APPLE_NOTARY_PROFILE" \
            --wait | tee "$NOTARY_OUT"
        NOTARIZED=1
    elif [[ -n "${APPLE_API_KEY_PATH:-}" && -n "${APPLE_API_KEY_ID:-}" && -n "${APPLE_API_ISSUER_ID:-}" ]]; then
        echo "Submitting $DMG_NAME for Apple Notarization via App Store Connect API Key..."
        xcrun notarytool submit "$OUT_DIR/$DMG_NAME" \
            --key "$APPLE_API_KEY_PATH" \
            --key-id "$APPLE_API_KEY_ID" \
            --issuer "$APPLE_API_ISSUER_ID" \
            --wait | tee "$NOTARY_OUT"
        NOTARIZED=1
    else
        echo "Notice: Signed with Developer ID, skipping Apple Notarization (no APPLE_NOTARY_PROFILE or API key configured)."
    fi

    if [[ "$NOTARIZED" == "1" ]]; then
        if ! grep -q "status: Accepted" "$NOTARY_OUT"; then
            echo "Error: Apple Notarization did not return 'status: Accepted'." >&2
            exit 1
        fi
        xcrun stapler staple "$OUT_DIR/$DMG_NAME"
        xcrun stapler validate "$OUT_DIR/$DMG_NAME"
        xcrun stapler staple "$APP_DIR"
        xcrun stapler validate "$APP_DIR"
        /usr/sbin/spctl -a -vvv -t open --context context:primary-signature "$OUT_DIR/$DMG_NAME" || true
        /usr/sbin/spctl -a -vvv -t exec "$APP_DIR" || true
    fi
fi

# 5. Sync signed (and stapled) Typibook.app back to the Tauri bundle path on disk
rm -rf "$INPUT_APP_ABS"
/usr/bin/ditto "$APP_DIR" "$INPUT_APP_ABS"

# 6. Emit portable tarball archive containing signed/stapled Typibook.app + standalone CLI
TAR_STAGE="$WORK_DIR/typibook-${VERSION}-macos-${ARCH}"
mkdir -p "$TAR_STAGE"
/usr/bin/ditto "$APP_DIR" "$TAR_STAGE/Typibook.app"
cp "$APP_DIR/Contents/MacOS/typibook-engine" "$TAR_STAGE/typibook-engine"
cp "$ROOT_DIR/README.md" "$ROOT_DIR/LICENSE" "$TAR_STAGE/"
TAR_NAME="typibook-${VERSION}-macos-${ARCH}.tar.gz"
tar -C "$WORK_DIR" -czf "$OUT_DIR/$TAR_NAME" "typibook-${VERSION}-macos-${ARCH}"

# 7. Emit & verify SHA-256 checksums AFTER signing & stapling
(cd "$OUT_DIR" && shasum -a 256 "$DMG_NAME" "$TAR_NAME" > SHA256SUMS-macos.txt && shasum -a 256 -c SHA256SUMS-macos.txt)
echo "Packaged $OUT_DIR/$DMG_NAME and $OUT_DIR/$TAR_NAME"
