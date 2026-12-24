#!/bin/sh
set -eu
PATH="$HOME/.local/bin:$HOME/.agy/bin:$HOME/.kiro/bin:$HOME/.npm-global/bin:$HOME/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export PATH

PROVIDER="${1:-}"
WORKSPACE_PATH="${2:-}"

case "$PROVIDER" in
  agy|antigravity)
    CLI_CMD="agy"
    ;;
  codex)
    CLI_CMD="codex"
    ;;
  kiro|kiro-cli)
    CLI_CMD="kiro-cli"
    ;;
  github|github_copilot|copilot)
    CLI_CMD="copilot"
    ;;
  *)
    echo "Usage: login.sh <agy|codex|kiro|github> [workspace_path]" >&2
    exit 1
    ;;
esac

if [ -n "$WORKSPACE_PATH" ]; then
  if [ ! -d "$WORKSPACE_PATH" ]; then
    echo "Workspace path not accessible in WSL: $WORKSPACE_PATH" >&2
    exit 1
  fi
  cd -- "$WORKSPACE_PATH"
fi

RESOLVED=$(command -v -- "$CLI_CMD" 2>/dev/null || true)
if [ -z "$RESOLVED" ]; then
  echo "$CLI_CMD is not installed inside this WSL distro." >&2
  exit 1
fi

case "$RESOLVED" in
  /*)
    ;;
  *)
    echo "$CLI_CMD did not resolve to an executable path: $RESOLVED" >&2
    exit 1
    ;;
esac

REAL=$(readlink -f -- "$RESOLVED" 2>/dev/null || printf '%s' "$RESOLVED")
RESOLVED_LOWER=$(printf '%s' "$RESOLVED" | LC_ALL=C tr 'A-Z' 'a-z')
REAL_LOWER=$(printf '%s' "$REAL" | LC_ALL=C tr 'A-Z' 'a-z')

case "$RESOLVED_LOWER:$REAL_LOWER" in
  /mnt/[a-z]/*:*|*:/mnt/[a-z]/*|*.exe:*|*:*.exe|*.cmd:*|*:*.cmd|*.bat:*|*:*.bat|*.ps1:*|*:*.ps1)
    echo "ERROR: $CLI_CMD resolves to Windows interop path $REAL. Install the native Linux CLI for Account 2." >&2
    exit 1
    ;;
esac

case "$CLI_CMD" in
  agy) exec "$RESOLVED" login --no-browser ;;
  codex) exec "$RESOLVED" login --device-auth ;;
  kiro-cli) exec "$RESOLVED" login --use-device-flow ;;
  copilot) exec "$RESOLVED" login --device-code ;;
esac
