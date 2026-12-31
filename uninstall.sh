#!/bin/sh
# AppForge uninstaller for macOS and Linux: reverses install.sh.
#
#   sh AppForge/uninstall.sh [-y|--yes] [--keep-data] [--purge-data] [--keep-browser] [--home DIR]
#
# Always removes: the VS Code / Claude Code registrations, the `appforge` command, shell completions, the private
# Node.js, the downloaded copy of AppForge, caches, models, browser profiles, manifest, and the managed profile lines.
# Keeps your memory and settings by default (asks [y/N], or pass --purge-data). A folder you cloned yourself is left alone.

set -u

AUTO_YES=0
KEEP_DATA=0
PURGE_DATA=0
KEEP_BROWSER=0
CUSTOM_HOME="${APPFORGE_HOME:-}"
EXPLICIT_HOME=0
SKIP_PID=""

while [ $# -gt 0 ]; do
  case "$1" in
    -y|--yes) AUTO_YES=1 ;;
    --keep-data) KEEP_DATA=1 ;;
    --purge-data) PURGE_DATA=1 ;;
    --keep-browser) KEEP_BROWSER=1 ;;
    --skip-pid)
      shift
      [ $# -gt 0 ] || { echo "--skip-pid requires a PID" >&2; exit 2; }
      SKIP_PID="$1"
      ;;
    --home)
      shift
      [ $# -gt 0 ] || { echo "--home requires a directory" >&2; exit 2; }
      CUSTOM_HOME="$1"
      EXPLICIT_HOME=1
      ;;
    --home=*)
      CUSTOM_HOME="${1#--home=}"
      EXPLICIT_HOME=1
      ;;
    -h|--help)
      echo "Usage: uninstall.sh [-y|--yes] [--keep-data] [--purge-data] [--keep-browser] [--home DIR]"
      exit 0
      ;;
    *) echo "Unknown flag: $1" >&2; exit 2 ;;
  esac
  shift
done

[ "${APPFORGE_AUTO_UNINSTALL:-}" = "1" ] && AUTO_YES=1

if [ -n "$CUSTOM_HOME" ]; then
  BASE="$CUSTOM_HOME"
elif [ "$(uname -s)" = "Darwin" ]; then
  BASE="$HOME/Library/Application Support/AppForge"
else
  BASE="${XDG_DATA_HOME:-$HOME/.local/share}/appforge"
fi
if [ "$(uname -s)" = "Darwin" ]; then
  CAMOUFOX="$HOME/Library/Caches/camoufox"
else
  CAMOUFOX="${XDG_CACHE_HOME:-$HOME/.cache}/camoufox"
fi
NODE="$BASE/node/bin/node"
TOOL_BIN="$HOME/.local/bin"

confirm_default_no() {
  [ "$AUTO_YES" = "1" ] && return 0
  [ "${CI:-}" = "1" ] || [ "${CI:-}" = "true" ] && return 1
  [ -r /dev/tty ] || return 1
  printf '%s [y/N] ' "$1" > /dev/tty
  read -r answer < /dev/tty || return 1
  case "$answer" in [yY]*) return 0 ;; *) return 1 ;; esac
}

remove() { if [ -e "$1" ] || [ -L "$1" ]; then rm -rf "$1" && echo "Removed $1"; fi; }

strip_profile() {
  rc="$1"
  [ -f "$rc" ] || return 0
  grep -qE 'appforge: ~/.local/bin|# >>> appforge:(path|completion) >>>' "$rc" 2>/dev/null || return 0
  tmp="$(mktemp "${TMPDIR:-/tmp}/appforge-rc-XXXXXX")"
  if ! awk '
    /# >>> appforge:(path|completion) >>>/ { skip=1; next }
    /# <<< appforge:(path|completion) <<</ { skip=0; next }
    /appforge: ~\/\.local\/bin/ { next }
    !skip { print }
  ' "$rc" > "$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  if [ -L "$rc" ]; then
    # Keep symlinked dotfiles as symlinks; stage a same-dir copy and verify before overwriting.
    cat "$tmp" > "$rc" && rm -f "$tmp"
  else
    rc_tmp="$(mktemp "$(dirname "$rc")/.appforge-rc-XXXXXX")"
    cp "$tmp" "$rc_tmp" && mv "$rc_tmp" "$rc" && rm -f "$tmp"
  fi
  echo "Removed AppForge entries from $rc"
}

here=""
case "$0" in */uninstall.sh|uninstall.sh) here=$(cd "$(dirname "$0")" && pwd) ;; esac
CLI=""
for d in "$here" "$BASE/app"; do
  if [ -n "$d" ] && [ -f "$d/dist/server/src/cli.js" ]; then CLI="$d/dist/server/src/cli.js"; break; fi
done
if [ "$EXPLICIT_HOME" = "1" ]; then
  echo "Skipped client unregister, shim, and shell profile cleanup because --home was specified."
elif [ -n "$CLI" ] && [ -x "$NODE" ]; then
  "$NODE" "$CLI" unregister all
else
  echo "AppForge's CLI is not there; remove 'appforge' from VS Code's mcp.json and run 'claude mcp remove appforge' if needed."
fi

target_node="$BASE/node/bin/node"
killed_any=0
ps -eo pid=,args= 2>/dev/null | while read -r pid args; do
  case "$args" in
    *"$target_node"*)
      [ -n "$SKIP_PID" ] && [ "$pid" = "$SKIP_PID" ] && continue
      kill -TERM "$pid" 2>/dev/null || true
      killed_any=1
      ;;
  esac
done
# Brief wait so running servers can flush SQLite WALs before files are deleted.
i=0
while [ "$i" -lt 10 ]; do
  still=$(ps -eo pid=,args= 2>/dev/null | awk -v t="$target_node" -v s="$SKIP_PID" 'index($0, t) && ($1 != s) { found=1 } END { print found+0 }')
  [ "$still" = "0" ] && break
  sleep 0.2
  i=$((i + 1))
done
if [ "$EXPLICIT_HOME" != "1" ]; then
  remove "$TOOL_BIN/appforge"
  zsh_dir="${ZDOTDIR:-$HOME}"
  for rc in "$HOME/.profile" "$HOME/.bashrc" "$zsh_dir/.zshrc" "$zsh_dir/.zprofile"; do
    strip_profile "$rc"
  done
  rm -f "$zsh_dir"/.zcompdump* 2>/dev/null || true
fi

for sub in app node cache models browser logs completions install-manifest.json; do
  remove "$BASE/$sub"
done

if [ -e "$BASE/memory" ] || [ -e "$BASE/config.json" ]; then
  if [ "$KEEP_DATA" = "1" ]; then
    echo "Kept $BASE/memory and config.json."
  elif [ "$PURGE_DATA" = "1" ] || { [ "$AUTO_YES" = "0" ] && confirm_default_no "Delete your AppForge memory and settings in $BASE?"; }; then
    remove "$BASE/memory"
    remove "$BASE/config.json"
  else
    echo "Kept $BASE/memory and config.json; pass --purge-data to delete them."
  fi
fi
rmdir "$BASE" 2>/dev/null || true

if [ "$KEEP_BROWSER" = "0" ] && [ -d "$CAMOUFOX" ] && confirm_default_no "Delete the Camoufox browser download ($CAMOUFOX, ~300 MB; other camofox tools use it too)?"; then
  remove "$CAMOUFOX"
fi

echo ""
if [ -n "$here" ] && [ "$here" != "$BASE/app" ]; then
  echo "AppForge is uninstalled. You can now delete the folder $here."
else
  echo "AppForge is uninstalled."
fi
