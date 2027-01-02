#!/usr/bin/env bash
set -euo pipefail

VERSION="${1:?usage: generate-homebrew-cask.sh <vX.Y.Z> <DMG_SHA256> <OUT_FILE> [REPO]}"
DMG_SHA256="${2:?usage: generate-homebrew-cask.sh <vX.Y.Z> <DMG_SHA256> <OUT_FILE> [REPO]}"
OUT_FILE="${3:?usage: generate-homebrew-cask.sh <vX.Y.Z> <DMG_SHA256> <OUT_FILE> [REPO]}"
REPO="${4:-zzqDeco/typibook}"

SHORT_VER="${VERSION#v}"
mkdir -p "$(dirname "$OUT_FILE")"

cat > "$OUT_FILE" <<EOF
cask "typibook" do
  arch arm: "arm64"

  version "${SHORT_VER}"
  sha256 "${DMG_SHA256}"

  url "https://github.com/${REPO}/releases/download/v#{version}/Typibook-v#{version}-macos-#{arch}.dmg"
  name "Typibook"
  desc "Local-first hexagonal literary content engine and native writing studio"
  homepage "https://github.com/${REPO}"

  depends_on macos: ">= :big_sur"

  app "Typibook.app"

  zap trash: [
    "~/Library/Application Support/com.typibook.desktop",
    "~/Library/Caches/com.typibook.desktop",
    "~/Library/Preferences/com.typibook.desktop.plist",
    "~/Library/WebKit/com.typibook.desktop",
  ]
end
EOF

echo "Generated Homebrew Cask at $OUT_FILE"
