#!/usr/bin/env bash
set -euo pipefail

# Automates Apple Developer ID Application CSR preparation, PKCS#12 packaging,
# local Keychain / notarytool profile registration, and GitHub Actions Secrets sync
# for Typibook releases. Never prints private keys, passwords, or token values.

SIGNING_DIR="${TYPIBOOK_SIGNING_DIR:-$HOME/.config/typibook-signing}"
KEY_PATH="$SIGNING_DIR/developer_id.key"
CSR_PATH="$SIGNING_DIR/Typibook-DeveloperID.certSigningRequest"
P12_PATH="$SIGNING_DIR/developer_id.p12"
PASS_PATH="$SIGNING_DIR/p12_password.txt"
DEFAULT_EMAIL="${TYPIBOOK_APPLE_EMAIL:-thermotics@icloud.com}"
DEFAULT_CN="${TYPIBOOK_APPLE_CN:-Ziqian Zhao}"
DEFAULT_TEAM_ID="${TYPIBOOK_APPLE_TEAM_ID:-92ULR275Z5}"
DEFAULT_REPO="${TYPIBOOK_GITHUB_REPO:-zzqDeco/typibook}"
NOTARY_PROFILE="${TYPIBOOK_NOTARY_PROFILE:-typibook-notary}"

REQUIRED_SECRETS=(
    APPLE_CERTIFICATE_P12_BASE64
    APPLE_CERTIFICATE_PASSWORD
    APPLE_SIGNING_IDENTITY
    APPLE_TEAM_ID
    APPLE_API_KEY_ID
    APPLE_API_ISSUER_ID
    APPLE_API_KEY_P8_BASE64
)

usage() {
    cat <<'EOF'
Usage:
  scripts/setup-apple-signing.sh --check [--repo OWNER/REPO]
  scripts/setup-apple-signing.sh --sync-from-dir <SIGNING_DIR> [--repo OWNER/REPO]
  scripts/setup-apple-signing.sh --prepare-csr [--force]
  scripts/setup-apple-signing.sh --import <developerID_application.cer> \
      [--p8 <AuthKey_XXXX.p8> --key-id <KEY_ID> --issuer-id <ISSUER_UUID>] \
      [--team-id <TEAM_ID>] [--repo OWNER/REPO] [--sync-github]
EOF
}

MODE=""
FORCE=0
CER_PATH=""
P8_PATH=""
KEY_ID=""
ISSUER_ID=""
TEAM_ID="$DEFAULT_TEAM_ID"
REPO="$DEFAULT_REPO"
SYNC_GITHUB=0
SYNC_FROM_DIR=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        --check)
            MODE="check"
            shift
            ;;
        --sync-from-dir)
            MODE="sync-dir"
            SYNC_FROM_DIR="${2:?--sync-from-dir requires a directory path}"
            shift 2
            ;;
        --prepare-csr)
            MODE="prepare"
            shift
            ;;
        --force)
            FORCE=1
            shift
            ;;
        --import)
            MODE="import"
            CER_PATH="${2:?--import requires a .cer file path}"
            shift 2
            ;;
        --p8)
            P8_PATH="${2:?--p8 requires an AuthKey .p8 path}"
            shift 2
            ;;
        --key-id)
            KEY_ID="${2:?--key-id requires a value}"
            shift 2
            ;;
        --issuer-id)
            ISSUER_ID="${2:?--issuer-id requires a UUID}"
            shift 2
            ;;
        --team-id)
            TEAM_ID="${2:?--team-id requires a value}"
            shift 2
            ;;
        --repo)
            REPO="${2:?--repo requires OWNER/REPO}"
            shift 2
            ;;
        --sync-github)
            SYNC_GITHUB=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            usage >&2
            exit 1
            ;;
    esac
done

if [[ -z "$MODE" ]]; then
    MODE="check"
fi

check_secrets() {
    command -v gh >/dev/null 2>&1 || { echo "gh CLI is required." >&2; exit 1; }
    local existing missing=0 s
    existing="$(gh secret list --repo "$REPO" --json name --jq '.[].name')"
    printf 'Apple release signing secret status for %s:\n' "$REPO"
    for s in "${REQUIRED_SECRETS[@]}"; do
        if grep -Fxq "$s" <<< "$existing"; then
            printf '  [OK]      %s\n' "$s"
        else
            printf '  [MISSING] %s\n' "$s"
            missing=$((missing + 1))
        fi
    done
    if [[ $missing -gt 0 ]]; then
        printf 'Missing %d/%d required Apple signing secret(s).\n' "$missing" "${#REQUIRED_SECRETS[@]}" >&2
        return 1
    fi
    printf 'All %d required Apple signing secrets are configured.\n' "${#REQUIRED_SECRETS[@]}"
    return 0
}

if [[ "$MODE" == "check" ]]; then
    check_secrets
    exit $?
fi

if [[ "$MODE" == "sync-dir" ]]; then
    command -v gh >/dev/null 2>&1 || { echo "gh CLI is required." >&2; exit 1; }
    [[ -d "$SYNC_FROM_DIR" ]] || { echo "Directory not found: $SYNC_FROM_DIR" >&2; exit 1; }

    SRC_P12="$SYNC_FROM_DIR/developer_id.p12"
    SRC_PASS="$SYNC_FROM_DIR/p12_password.txt"
    SRC_README="$SYNC_FROM_DIR/README.txt"
    [[ -f "$SRC_P12" ]] || { echo "Missing $SRC_P12" >&2; exit 1; }
    [[ -f "$SRC_PASS" ]] || { echo "Missing $SRC_PASS" >&2; exit 1; }
    [[ -f "$SRC_README" ]] || { echo "Missing $SRC_README" >&2; exit 1; }

    SRC_TEAM_ID="$(awk -F': *' '/^Team ID:/{print $2; exit}' "$SRC_README" | tr -d '\r')"
    SRC_IDENTITY="$(awk -F': *' '/^Signing Identity:/{print $2; exit}' "$SRC_README" | tr -d '\r')"
    SRC_KEY_ID="$(awk -F': *' '/^API Key ID:/{print $2; exit}' "$SRC_README" | tr -d '\r')"
    SRC_ISSUER_ID="$(awk -F': *' '/^API Issuer ID:/{print $2; exit}' "$SRC_README" | tr -d '\r')"

    [[ -n "$SRC_TEAM_ID" ]] || { echo "Could not parse Team ID from $SRC_README" >&2; exit 1; }
    [[ -n "$SRC_IDENTITY" ]] || { echo "Could not parse Signing Identity from $SRC_README" >&2; exit 1; }
    [[ -n "$SRC_KEY_ID" ]] || { echo "Could not parse API Key ID from $SRC_README" >&2; exit 1; }
    [[ -n "$SRC_ISSUER_ID" ]] || { echo "Could not parse API Issuer ID from $SRC_README" >&2; exit 1; }

    SRC_P8="${P8_PATH:-$SYNC_FROM_DIR/AuthKey_${SRC_KEY_ID}.p8}"
    [[ -f "$SRC_P8" ]] || { echo "Missing App Store Connect .p8 file in $SYNC_FROM_DIR" >&2; exit 1; }

    base64 -i "$SRC_P12" | tr -d '\n' | gh secret set APPLE_CERTIFICATE_P12_BASE64 --repo "$REPO"
    tr -d '\r\n' < "$SRC_PASS" | gh secret set APPLE_CERTIFICATE_PASSWORD --repo "$REPO"
    printf '%s' "$SRC_IDENTITY" | gh secret set APPLE_SIGNING_IDENTITY --repo "$REPO"
    printf '%s' "$SRC_TEAM_ID" | gh secret set APPLE_TEAM_ID --repo "$REPO"
    printf '%s' "$SRC_KEY_ID" | gh secret set APPLE_API_KEY_ID --repo "$REPO"
    printf '%s' "$SRC_ISSUER_ID" | gh secret set APPLE_API_ISSUER_ID --repo "$REPO"
    base64 -i "$SRC_P8" | tr -d '\n' | gh secret set APPLE_API_KEY_P8_BASE64 --repo "$REPO"

    check_secrets
    exit 0
fi

mkdir -p -m 700 "$SIGNING_DIR"

if [[ "$MODE" == "prepare" ]]; then
    if [[ ! -f "$KEY_PATH" || "$FORCE" == "1" ]]; then
        openssl genrsa -out "$KEY_PATH" 2048 2>/dev/null
        chmod 600 "$KEY_PATH"
    fi
    if [[ ! -f "$CSR_PATH" || "$FORCE" == "1" ]]; then
        openssl req -new \
            -key "$KEY_PATH" \
            -subj "/emailAddress=${DEFAULT_EMAIL}/CN=${DEFAULT_CN}/C=CN" \
            -out "$CSR_PATH"
        chmod 644 "$CSR_PATH"
    fi
    openssl req -in "$CSR_PATH" -noout -subject -verify
    cat <<EOF

CSR ready at:
  $CSR_PATH

Next steps (Team $TEAM_ID):
  1. Open https://developer.apple.com/account/resources/certificates/add
     Choose "Developer ID Application", upload the CSR above, and download developerID_application.cer.
  2. Open https://appstoreconnect.apple.com/access/integrations/api
     Generate an App Store Connect API Key, download AuthKey_<KEY_ID>.p8, and copy Key ID & Issuer ID.
  3. Run:
     ./scripts/setup-apple-signing.sh --import ~/Downloads/developerID_application.cer \\
       --p8 ~/Downloads/AuthKey_<KEY_ID>.p8 --key-id <KEY_ID> --issuer-id <ISSUER_UUID> --sync-github
EOF
    exit 0
fi

# --import flow
[[ -f "$KEY_PATH" ]] || { echo "Missing private key $KEY_PATH; run --prepare-csr first." >&2; exit 1; }
[[ -f "$CER_PATH" ]] || { echo "Certificate file not found: $CER_PATH" >&2; exit 1; }

WORK_DIR="$(mktemp -d /tmp/typibook-cert-XXXXXX)"
trap 'rm -rf "$WORK_DIR"' EXIT

PEM_CERT="$WORK_DIR/cert.pem"
if openssl x509 -inform DER -in "$CER_PATH" -out "$PEM_CERT" 2>/dev/null; then
    :
elif openssl x509 -inform PEM -in "$CER_PATH" -out "$PEM_CERT" 2>/dev/null; then
    :
else
    echo "Failed to parse $CER_PATH as DER or PEM X.509 certificate." >&2
    exit 1
fi

IDENTITY_CN="$(openssl x509 -in "$PEM_CERT" -noout -subject -nameopt RFC2253 \
    | sed -n 's/.*CN=\([^,]*\).*/\1/p')"
[[ -n "$IDENTITY_CN" ]] || { echo "Could not extract Common Name (CN) from $CER_PATH" >&2; exit 1; }
echo "Parsed certificate identity: $IDENTITY_CN"

CERT_PUB_HASH="$(openssl x509 -in "$PEM_CERT" -pubkey -noout | openssl sha256)"
KEY_PUB_HASH="$(openssl pkey -in "$KEY_PATH" -pubout | openssl sha256)"
[[ "$CERT_PUB_HASH" == "$KEY_PUB_HASH" ]] || { echo "Error: $CER_PATH does not match private key $KEY_PATH." >&2; exit 1; }

if [[ ! -f "$PASS_PATH" ]]; then
    openssl rand -base64 32 | tr -d '\n' > "$PASS_PATH"
    chmod 600 "$PASS_PATH"
fi

P12_OPENSSL="openssl"
P12_LEGACY_FLAG=()
if [[ -x /usr/bin/openssl ]] && /usr/bin/openssl version 2>/dev/null | grep -q '^LibreSSL'; then
    P12_OPENSSL="/usr/bin/openssl"
elif openssl version 2>/dev/null | grep -qE '^OpenSSL [3-9]\.'; then
    P12_LEGACY_FLAG=(-legacy)
fi

CA_CHAIN="$WORK_DIR/ca_chain.pem"
CERTFILE_ARGS=()
if security find-certificate -a -c "Developer ID Certification Authority" -p > "$CA_CHAIN" 2>/dev/null \
    && [[ -s "$CA_CHAIN" ]]; then
    CERTFILE_ARGS=(-certfile "$CA_CHAIN")
fi

"$P12_OPENSSL" pkcs12 -export ${P12_LEGACY_FLAG[@]+"${P12_LEGACY_FLAG[@]}"} \
    -inkey "$KEY_PATH" \
    -in "$PEM_CERT" \
    ${CERTFILE_ARGS[@]+"${CERTFILE_ARGS[@]}"} \
    -out "$P12_PATH" \
    -passout "file:$PASS_PATH"
chmod 600 "$P12_PATH"

P12_PASS="$(cat "$PASS_PATH")"
security import "$P12_PATH" \
    -k "$HOME/Library/Keychains/login.keychain-db" \
    -P "$P12_PASS" \
    -T /usr/bin/codesign \
    -T /usr/bin/security >/dev/null
unset P12_PASS

echo "Imported signing identity into login.keychain-db:"
security find-identity -v -p codesigning | grep "Developer ID Application" || true

if [[ -n "$P8_PATH" ]]; then
    [[ -f "$P8_PATH" ]] || { echo "API key file not found: $P8_PATH" >&2; exit 1; }
    [[ -n "$KEY_ID" && -n "$ISSUER_ID" ]] || { echo "--p8 requires both --key-id and --issuer-id" >&2; exit 1; }
    xcrun notarytool store-credentials "$NOTARY_PROFILE" \
        --key "$P8_PATH" \
        --key-id "$KEY_ID" \
        --issuer "$ISSUER_ID" \
        --validate
    echo "Stored validated notarytool keychain profile: $NOTARY_PROFILE"
fi

if [[ "$SYNC_GITHUB" == "1" ]]; then
    base64 -i "$P12_PATH" | tr -d '\n' | gh secret set APPLE_CERTIFICATE_P12_BASE64 --repo "$REPO"
    tr -d '\r\n' < "$PASS_PATH" | gh secret set APPLE_CERTIFICATE_PASSWORD --repo "$REPO"
    printf '%s' "$IDENTITY_CN" | gh secret set APPLE_SIGNING_IDENTITY --repo "$REPO"
    printf '%s' "$TEAM_ID" | gh secret set APPLE_TEAM_ID --repo "$REPO"
    if [[ -n "$P8_PATH" ]]; then
        printf '%s' "$KEY_ID" | gh secret set APPLE_API_KEY_ID --repo "$REPO"
        printf '%s' "$ISSUER_ID" | gh secret set APPLE_API_ISSUER_ID --repo "$REPO"
        base64 -i "$P8_PATH" | tr -d '\n' | gh secret set APPLE_API_KEY_P8_BASE64 --repo "$REPO"
    fi
    check_secrets
fi
