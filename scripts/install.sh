#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_DIR="${GHUB_CONFIG_DIR:-$HOME/.config/github-ops}"
CONFIG_FILE="$CONFIG_DIR/config.json"
SSH_KEY="$HOME/.ssh/github_ops_ed25519"
SSH_CONFIG="$HOME/.ssh/config"

APP_ID=""
INSTALLATION_ID=""
KEY_FILE=""
OWNER=""
PROXY="${GHUB_SOCKS5:-}"
NO_SSH=0

usage() {
  cat <<'EOF'
Usage: bash scripts/install.sh [options]

  --app-id ID                GitHub App ID
  --installation-id ID       Installation ID on your account/org
  --key-file PATH            Downloaded GitHub App private key (.pem)
  --owner USERNAME           Default owner for repo commands
  --proxy HOST:PORT          Explicit SOCKS5 proxy (no automatic detection)
  --no-ssh                   Do not generate/configure the SSH deploy key
  -h, --help                 Show this help

The script is idempotent: existing config values are preserved unless overridden.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app-id) APP_ID="${2:?missing value for --app-id}"; shift 2 ;;
    --installation-id) INSTALLATION_ID="${2:?missing value for --installation-id}"; shift 2 ;;
    --key-file) KEY_FILE="${2:?missing value for --key-file}"; shift 2 ;;
    --owner) OWNER="${2:?missing value for --owner}"; shift 2 ;;
    --proxy) PROXY="${2:?missing value for --proxy}"; shift 2 ;;
    --no-ssh) NO_SSH=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

for bin in node curl git; do
  command -v "$bin" >/dev/null 2>&1 || { echo "ERROR: required binary missing: $bin" >&2; exit 1; }
done
if [[ "$NO_SSH" -eq 0 ]]; then
  for bin in ssh ssh-keygen; do
    command -v "$bin" >/dev/null 2>&1 || { echo "ERROR: required binary missing: $bin (or use --no-ssh)" >&2; exit 1; }
  done
fi

mkdir -p "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR"

if [[ -n "$KEY_FILE" ]]; then
  KEY_FILE="$(cd "$(dirname "$KEY_FILE")" && pwd)/$(basename "$KEY_FILE")"
  [[ -f "$KEY_FILE" ]] || { echo "ERROR: key file not found: $KEY_FILE" >&2; exit 1; }
  node -e 'const fs=require("fs"),c=require("crypto"); const p=process.argv[1]; try{c.createPrivateKey(fs.readFileSync(p,"utf8"));}catch(e){console.error("ERROR: invalid PEM private key:",e.message);process.exit(1)}' "$KEY_FILE"
fi

node - "$CONFIG_FILE" "$APP_ID" "$INSTALLATION_ID" "$KEY_FILE" "$OWNER" "$PROXY" <<'NODE'
const fs = require("fs");
const [file, appId, installationId, keyFile, owner, proxy] = process.argv.slice(2);
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
if (appId) cfg.app_id = String(appId);
if (installationId) cfg.installation_id = String(installationId);
if (keyFile) cfg.private_key_path = keyFile;
if (owner) cfg.owner = owner;
if (proxy) cfg.socks5 = proxy;
if (!cfg.private_key_path) cfg.private_key_path = file.replace(/config\.json$/, "app-private-key.pem");
fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
fs.chmodSync(file, 0o600);
console.log("Config:", file);
NODE

if [[ "$NO_SSH" -eq 0 ]]; then
  mkdir -p "$HOME/.ssh"
  chmod 700 "$HOME/.ssh"
  if [[ ! -f "$SSH_KEY" ]]; then
    ssh-keygen -t ed25519 -N "" -C "github-ops" -f "$SSH_KEY" >/dev/null
    echo "Generated SSH key: $SSH_KEY"
  else
    echo "SSH key already exists: $SSH_KEY"
  fi
  chmod 600 "$SSH_KEY"
  chmod 644 "$SSH_KEY.pub"

  if [[ -f "$SSH_CONFIG" ]]; then
    cp -p "$SSH_CONFIG" "$SSH_CONFIG.bak-github-ops-$(date +%Y%m%d-%H%M%S)"
  else
    touch "$SSH_CONFIG"
    chmod 600 "$SSH_CONFIG"
  fi

  node - "$SSH_CONFIG" <<'NODE'
const fs = require("fs");
const file = process.argv[2];
const begin = "# BEGIN github-ops managed";
const end = "# END github-ops managed";
const block = `${begin}
Host github.com
    HostName ssh.github.com
    Port 443
    User git
    IdentityFile ~/.ssh/github_ops_ed25519
    IdentitiesOnly yes
    StrictHostKeyChecking accept-new
${end}`;
let text = fs.readFileSync(file, "utf8");
const start = text.indexOf(begin);
if (start >= 0) {
  const finish = text.indexOf(end, start);
  text = finish >= 0 ? text.slice(0, start) + block + text.slice(finish + end.length) : block + "\n" + text.slice(start + begin.length);
} else {
  text = block + "\n\n" + text;
}
fs.writeFileSync(file, text, { mode: 0o600 });
console.log("SSH config updated (backup saved alongside):", file);
NODE

  echo
  echo "Next: add this public key to GitHub (Settings > SSH and GPG keys, or a repo Deploy Key with write access):"
  cat "$SSH_KEY.pub"
fi

echo
echo "Install complete. Verify authentication with:"
echo "  node \"$SCRIPT_DIR/ghub.mjs\" auth status"
if [[ "$NO_SSH" -eq 0 ]]; then
  echo "Verify git SSH with:"
  echo "  node \"$SCRIPT_DIR/ghub.mjs\" ssh test"
fi
