#!/bin/sh
set -u
PATH="$HOME/.local/bin:$HOME/.agy/bin:$HOME/.kiro/bin:$HOME/.npm-global/bin:$HOME/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export PATH

TARGET_INPUT="${2:-${1:-a}}"
case "$TARGET_INPUT" in
  /mnt/*)
    REST="${TARGET_INPUT#/mnt/}"
    DRIVE="${REST%%/*}"
    DRIVE=$(printf '%s' "$DRIVE" | LC_ALL=C tr 'A-Z' 'a-z')
    WORKSPACE_PATH="$TARGET_INPUT"
    ;;
  ?:*)
    DRIVE=$(printf '%s' "$TARGET_INPUT" | cut -c1 | LC_ALL=C tr 'A-Z' 'a-z')
    WORKSPACE_PATH=$(wslpath -u "$TARGET_INPUT" 2>/dev/null || true)
    ;;
  ?)
    DRIVE=$(printf '%s' "$TARGET_INPUT" | cut -c1 | LC_ALL=C tr 'A-Z' 'a-z')
    WORKSPACE_PATH=""
    ;;
  *)
    echo "Usage: setup.sh [drive letter or /mnt/<drive>/path]" >&2
    exit 1
    ;;
esac

case "$DRIVE" in
  a|b|c|d|e|f|g|h|i|j|k|l|m|n|o|p|q|r|s|t|u|v|w|x|y|z)
    ;;
  *)
    echo "Invalid drive letter: $TARGET_INPUT" >&2
    exit 1
    ;;
esac

CURRENT_UID=$(id -u 2>/dev/null || echo "")
CURRENT_USER=$(id -un 2>/dev/null || echo "unknown")
echo "WSL user: $CURRENT_USER (uid=${CURRENT_UID:-unknown}, HOME=${HOME:-})"
if [ "$CURRENT_UID" = "0" ]; then
  echo "WARN: Running as root. Configure a non-root default user in /etc/wsl.conf [user]."
fi

echo "Mount check: /mnt/$DRIVE"
if [ -d "/mnt/$DRIVE" ] && mountpoint -q "/mnt/$DRIVE"; then
  if [ -r "/mnt/$DRIVE" ] && [ -x "/mnt/$DRIVE" ]; then
    echo "OK: /mnt/$DRIVE accessible"
  else
    echo "WARN: /mnt/$DRIVE exists but is not readable"
  fi
else
  echo "MISSING: /mnt/$DRIVE not mounted"
  echo "Check the Windows drive exists and /etc/wsl.conf has [automount] enabled = true."
fi

if [ -n "$WORKSPACE_PATH" ]; then
  if [ -d "$WORKSPACE_PATH" ] && [ -x "$WORKSPACE_PATH" ] && [ -r "$WORKSPACE_PATH" ]; then
    echo "OK: workspace $WORKSPACE_PATH accessible"
    if [ ! -w "$WORKSPACE_PATH" ]; then echo "WARN: workspace is read-only"; fi
  else
    echo "WARN: workspace $WORKSPACE_PATH not found"
  fi
fi

echo "wsl.conf check:"
HAS_METADATA=0
if [ -f /etc/wsl.conf ]; then
  HAS_METADATA=$(awk '
    BEGIN { s = 0; m = 0 }
    /^[[:space:]]*#/ { next }
    /^[[:space:]]*\[/ { s = (tolower($0) ~ /^[[:space:]]*\[automount\][[:space:]]*$/); next }
    s && tolower($0) ~ /^[[:space:]]*options[[:space:]]*=.*(^|[^a-z0-9_])metadata([^a-z0-9_]|$)/ { m = 1 }
    END { print m }
  ' /etc/wsl.conf 2>/dev/null || echo 0)
  if [ "$HAS_METADATA" = "1" ]; then
    echo "OK: /etc/wsl.conf automount contains metadata option"
  else
    echo "WARN: /etc/wsl.conf exists without automount metadata option"
    echo "Suggested /etc/wsl.conf:"
    echo "[automount]"
    echo "enabled = true"
    echo "options = \"metadata,umask=077,fmask=177\""
    echo "[interop]"
    echo "appendWindowsPath = false"
    echo "[user]"
    echo "default = <name>"
  fi
else
  echo "MISSING: /etc/wsl.conf not configured"
  echo "Suggested /etc/wsl.conf (add manually, then run wsl --shutdown):"
  echo "[automount]"
  echo "enabled = true"
  echo "options = \"metadata,umask=077,fmask=177\""
  echo "[interop]"
  echo "appendWindowsPath = false"
  echo "[user]"
  echo "default = <name>"
fi

echo "CLI check:"
for CLI_NAME in agy codex kiro-cli copilot; do
  FOUND=$(command -v -- "$CLI_NAME" 2>/dev/null || true)
  if [ -z "$FOUND" ]; then
    echo "MISSING: $CLI_NAME"
  else
    REAL=$(readlink -f -- "$FOUND" 2>/dev/null || printf '%s' "$FOUND")
    FOUND_LOWER=$(printf '%s' "$FOUND" | LC_ALL=C tr 'A-Z' 'a-z')
    REAL_LOWER=$(printf '%s' "$REAL" | LC_ALL=C tr 'A-Z' 'a-z')
    case "$FOUND_LOWER:$REAL_LOWER" in
      /mnt/[a-z]/*:*|*:/mnt/[a-z]/*|*.exe:*|*:*.exe|*.cmd:*|*:*.cmd|*.bat:*|*:*.bat|*.ps1:*|*:*.ps1)
        echo "INTEROP: $CLI_NAME -> $REAL (Windows binary; install Linux CLI for isolated Account 2)"
        ;;
      *)
        echo "NATIVE: $CLI_NAME -> $FOUND"
        ;;
    esac
  fi
done
