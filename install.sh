#!/bin/sh
# AppForge installer for macOS and Linux.
#
#   curl -fsSL https://raw.githubusercontent.com/MateuszM02/AppForge/main/install.sh | sh
#
# or, from a downloaded copy (git clone or ZIP):
#
#   sh AppForge/install.sh
#
# What it does (no sudo needed):
#   1. Gets AppForge: uses the folder this script is in, else clones / downloads it to ~/.local/share/appforge/app
#      (macOS: ~/Library/Application Support/AppForge/app), or $APPFORGE_HOME/app.
#   2. Puts a private Node.js 24 LTS next to it (checked against nodejs.org's SHA-256 list); your own Node is not touched.
#   3. Installs the dependencies and builds AppForge (only when the version changed).
#   4. Downloads the Camoufox browser (~300 MB) and the repo-search models: asks for a profile, small / balanced /
#      best (about 0.2 / 1.2 / 2.6 GB), showing the estimated search time here; Enter = best.
#   5. Adds the `appforge` command (~/.local/bin), installs shell completions, and registers AppForge in VS Code and Claude Code.
#   6. Offers to log in to GitHub with the GitHub CLI if it is installed (needed for repo_search).
# Safe to re-run to update. uninstall.sh removes it all again.
#
# Environment variables: APPFORGE_HOME, APPFORGE_MINIMAL=1, APPFORGE_MODELS=small|balanced|best,
# APPFORGE_AUTO_INSTALL=1, APPFORGE_NO_EXTRAS=1, APPFORGE_NO_REGISTER=1, APPFORGE_DIR, APPFORGE_REF.

set -eu

# Include Homebrew paths on macOS so non-login subshells still find git, gh, and brew.
if [ "$(uname -s)" = "Darwin" ]; then
  for d in /opt/homebrew/bin /usr/local/bin; do
    if [ -d "$d" ]; then
      case ":$PATH:" in *":$d:"*) ;; *) PATH="$d:$PATH" ;; esac
    fi
  done
  export PATH
fi

REPO="MateuszM02/AppForge"
REF="${APPFORGE_REF:-main}"
if [ -n "${APPFORGE_HOME:-}" ]; then
  BASE="$APPFORGE_HOME"
elif [ "$(uname -s)" = "Darwin" ]; then
  BASE="$HOME/Library/Application Support/AppForge"
else
  BASE="${XDG_DATA_HOME:-$HOME/.local/share}/appforge"
fi
NODE_DIR="$BASE/node"
TOOL_BIN="$HOME/.local/bin"

has() { command -v "$1" >/dev/null 2>&1; }

# Yes/no question (default yes). Never blocks when nobody can answer (curl | sh reads the script from stdin).
confirm() {
  [ "${APPFORGE_AUTO_INSTALL:-}" = "1" ] && return 0
  [ "${CI:-}" = "1" ] || [ "${CI:-}" = "true" ] && return 1
  [ -r /dev/tty ] || return 1
  printf '%s [Y/n] ' "$1" > /dev/tty
  read -r answer < /dev/tty || return 1
  case "$answer" in [nN]*) return 1 ;; *) return 0 ;; esac
}

sha256() {
  if has sha256sum; then sha256sum "$1" | cut -d' ' -f1
  elif has shasum; then shasum -a 256 "$1" | cut -d' ' -f1
  elif has openssl; then openssl dgst -sha256 "$1" | awk '{print $NF}'
  else echo "Missing sha256 tool (install sha256sum, shasum, or openssl)." >&2; exit 1
  fi
}

preflight() {
  has curl || { echo "Missing required tool: curl" >&2; exit 1; }
  has tar || { echo "Missing required tool: tar" >&2; exit 1; }
  if ! has sha256sum && ! has shasum && ! has openssl; then
    echo "Missing required SHA-256 tool (sha256sum, shasum, or openssl)" >&2
    exit 1
  fi
}

swap_dir() {
  src="$1"
  dst="$2"
  prev="${dst}.prev-$$"
  rm -rf "$prev"
  if [ -e "$dst" ] || [ -L "$dst" ]; then
    mv "$dst" "$prev"
  fi
  if mv "$src" "$dst"; then
    rm -rf "$prev"
  else
    [ -e "$prev" ] && mv "$prev" "$dst" || true
    echo "Failed to move $src into $dst" >&2
    exit 1
  fi
}

get_app_dir() {
  here=""
  case "$0" in */install.sh|install.sh) here=$(cd "$(dirname "$0")" && pwd) ;; esac
  if [ -n "$here" ] && [ -f "$here/package.json" ] && grep -q '"name": *"appforge"' "$here/package.json"; then
    echo "Using AppForge in $here" >&2
    APP_DIR="$here"
    return
  fi
  APP_DIR="${APPFORGE_DIR:-$BASE/app}"
  if [ -d "$APP_DIR/.git" ]; then
    echo "Updating AppForge in $APP_DIR (git pull)..." >&2
    git -C "$APP_DIR" pull --ff-only >&2 || {
      # If history was rewritten, move a clean copy to the remote branch; refuse dirty trees.
      [ -z "$(git -C "$APP_DIR" status --porcelain)" ] || { echo "git pull failed in $APP_DIR (it has local changes: commit or remove them)" >&2; exit 1; }
      { git -C "$APP_DIR" fetch --depth 1 origin "$REF" && git -C "$APP_DIR" checkout -q -B "$REF" FETCH_HEAD; } >&2 \
        || { echo "git pull failed in $APP_DIR" >&2; exit 1; }
    }
  elif has git; then
    echo "Downloading AppForge to $APP_DIR (git clone)..." >&2
    mkdir -p "$(dirname "$APP_DIR")"
    tmp_parent=$(mktemp -d "$(dirname "$APP_DIR")/.appforge-clone-XXXXXX")
    tmp_clone="$tmp_parent/app"
    if ! git clone --depth 1 --branch "$REF" "https://github.com/$REPO.git" "$tmp_clone" >&2; then
      rm -rf "$tmp_parent"
      exit 1
    fi
    swap_dir "$tmp_clone" "$APP_DIR"
    rm -rf "$tmp_parent"
  else
    echo "Downloading AppForge to $APP_DIR..." >&2
    mkdir -p "$(dirname "$APP_DIR")"
    tmp=$(mktemp -d "$(dirname "$APP_DIR")/.appforge-dl-XXXXXX")
    archive="$tmp/appforge.tar.gz"
    stage="$tmp/src"
    mkdir -p "$stage"
    if ! curl -fsSL "https://codeload.github.com/$REPO/tar.gz/$REF" -o "$archive"; then
      rm -rf "$tmp"
      echo "Failed to download AppForge archive" >&2
      exit 1
    fi
    if ! tar -xzf "$archive" --strip-components=1 -C "$stage"; then
      rm -rf "$tmp"
      echo "Failed to extract AppForge archive" >&2
      exit 1
    fi
    swap_dir "$stage" "$APP_DIR"
    rm -rf "$tmp"
  fi
}

install_node() {
  if [ -x "$NODE_DIR/bin/node" ] && "$NODE_DIR/bin/node" --version | grep -q '^v24\.'; then
    echo "Node.js $("$NODE_DIR/bin/node" --version) (private copy) is ready."
    return
  fi
  case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) echo "Unsupported system $(uname -s)"; exit 1 ;; esac
  case "$(uname -m)" in x86_64|amd64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) echo "Unsupported CPU $(uname -m)"; exit 1 ;; esac
  echo "Downloading Node.js 24 LTS ($os-$arch)..."
  sums=$(curl -fsSL "https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt")
  line=$(printf '%s\n' "$sums" | grep -E " node-v24\.[0-9]+\.[0-9]+-$os-$arch\.tar\.gz\$" | head -1)
  expected=$(printf '%s\n' "$line" | awk '{print $1}')
  filename=$(printf '%s\n' "$line" | awk '{print $2}')
  [ -n "$expected" ] && [ -n "$filename" ] || { echo "Could not find a Node.js 24 LTS release for $os-$arch"; exit 1; }
  name="${filename%.tar.gz}"
  version="${name#node-}"
  version="${version%-$os-$arch}"
  mkdir -p "$BASE"
  tmp=$(mktemp -d "$BASE/.node-dl-XXXXXX")
  curl -fsSL "https://nodejs.org/dist/latest-v24.x/$filename" -o "$tmp/$filename"
  actual=$(sha256 "$tmp/$filename")
  [ "$expected" = "$actual" ] || { rm -rf "$tmp"; echo "Node.js download is corrupt (SHA-256 mismatch)"; exit 1; }
  tar -xzf "$tmp/$filename" -C "$tmp"
  swap_dir "$tmp/$name" "$NODE_DIR"
  rm -rf "$tmp"
  echo "Node.js $version installed in $NODE_DIR"
}

json_version() { [ -f "$1" ] && sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$1" | head -1 || true; }
json_commit() { [ -f "$1" ] && sed -n 's/.*"gitCommit": *"\([^"]*\)".*/\1/p' "$1" | head -1 || true; }

build_appforge() {
  want=$(json_version "$APP_DIR/package.json")
  built=$(json_version "$APP_DIR/dist/build.json")
  want_node=$("$NODE_DIR/bin/node" -p "process.versions.node.split('.')[0]")
  built_node=$([ -f "$APP_DIR/dist/build.json" ] && sed -n 's/.*"nodeMajor": *\([0-9]*\).*/\1/p' "$APP_DIR/dist/build.json" | head -1 || true)
  want_commit=$(git -C "$APP_DIR" rev-parse HEAD 2>/dev/null || true)
  built_commit=$(json_commit "$APP_DIR/dist/build.json")
  commit_ok=1
  if [ -n "$want_commit" ] && [ -n "$built_commit" ] && [ "$want_commit" != "$built_commit" ]; then
    commit_ok=0
  fi
  if [ -n "$built" ] && [ "$built" = "$want" ] && [ "$built_node" = "$want_node" ] && [ "$commit_ok" = "1" ] && [ -d "$APP_DIR/node_modules" ] && [ -f "$APP_DIR/dist/reporadar/headless.mjs" ]; then
    echo "AppForge $want is already built."
    return
  fi
  echo "Installing AppForge $want (built before: ${built:-none})..."
  (cd "$APP_DIR" && PATH="$NODE_DIR/bin:$PATH" CAMOFOX_SKIP_DOWNLOAD=1 npm ci --no-audit --no-fund --loglevel=error && PATH="$NODE_DIR/bin:$PATH" npm run build --silent)
}

add_managed_block() {
  rc="$1"
  marker="$2"
  body="$3"
  [ -f "$rc" ] || touch "$rc"
  grep -q "# >>> $marker >>>" "$rc" 2>/dev/null && return 0
  printf '\n# >>> %s >>>\n%s\n# <<< %s <<<\n' "$marker" "$body" "$marker" >> "$rc"
}

install_shim() {
  mkdir -p "$TOOL_BIN"
  cat > "$TOOL_BIN/appforge" <<EOF
#!/bin/sh
exec "$NODE_DIR/bin/node" "$APP_DIR/dist/server/src/cli.js" "\$@"
EOF
  chmod +x "$TOOL_BIN/appforge"

  path_added=0
  case ":$PATH:" in
    *":$TOOL_BIN:"*) ;;
    *)
      add_path_if() {
        rc="$1"
        zsh_rc="${ZDOTDIR:-$HOME}/.zshrc"
        if [ -f "$rc" ] || [ "$rc" = "$HOME/.profile" ] || { [ "$(uname -s)" = "Darwin" ] && [ "$rc" = "$zsh_rc" ]; }; then
          add_managed_block "$rc" "appforge:path" 'export PATH="$HOME/.local/bin:$PATH"'
          path_added=1
        fi
      }
      zsh_dir="${ZDOTDIR:-$HOME}"
      if [ "$(uname -s)" = "Darwin" ]; then
        add_path_if "$zsh_dir/.zshrc"
        add_path_if "$zsh_dir/.zprofile"
        add_path_if "$HOME/.profile"
      else
        add_path_if "$HOME/.profile"
        add_path_if "$HOME/.bashrc"
        [ -f "$zsh_dir/.zshrc" ] && add_path_if "$zsh_dir/.zshrc"
      fi
      if [ "$path_added" = "1" ]; then
        echo "Added ~/.local/bin to your PATH (new terminals will find 'appforge')."
      fi
      ;;
  esac

  # Install shell completions when shipped in the repo.
  if [ -d "$APP_DIR/completions" ]; then
    comp_dir="$BASE/completions"
    mkdir -p "$comp_dir"
    zsh_dir="${ZDOTDIR:-$HOME}"
    if [ -f "$APP_DIR/completions/_appforge" ]; then
      cp "$APP_DIR/completions/_appforge" "$comp_dir/_appforge"
      if [ -f "$zsh_dir/.zshrc" ] || [ "$(uname -s)" = "Darwin" ]; then
        zsh_comp_block="fpath=(\"$comp_dir\" \$fpath)
if (( \$+functions[compdef] )); then
  autoload -Uz _appforge && compdef _appforge appforge
else
  autoload -Uz compinit && compinit -i
fi"
        add_managed_block "$zsh_dir/.zshrc" "appforge:completion" "$zsh_comp_block"
        rm -f "$zsh_dir"/.zcompdump* 2>/dev/null || true
      fi
    fi
    if [ -f "$APP_DIR/completions/appforge.bash" ]; then
      cp "$APP_DIR/completions/appforge.bash" "$comp_dir/appforge.bash"
      if [ -f "$HOME/.bashrc" ]; then
        add_managed_block "$HOME/.bashrc" "appforge:completion" "[ -r \"$comp_dir/appforge.bash\" ] && . \"$comp_dir/appforge.bash\""
      fi
    fi
  fi
}

extras() {
  [ "${APPFORGE_NO_EXTRAS:-}" = "1" ] && return
  if ! has gh; then
    echo ""
    echo "The GitHub CLI (gh) is not installed. repo_search needs a GitHub login (5,000 requests an hour instead of 60)."
    if has brew && confirm "Install the GitHub CLI with Homebrew now?"; then
      brew install gh || echo "Homebrew could not install gh."
    else
      echo "Install it from https://cli.github.com (or set GITHUB_TOKEN), then run: gh auth login"
    fi
  fi
  if has gh && [ -z "${GITHUB_TOKEN:-}" ] && ! gh auth status >/dev/null 2>&1; then
    if [ "${APPFORGE_AUTO_INSTALL:-}" != "1" ] && confirm "Log in to GitHub now? (opens your browser; read-only use)"; then
      gh auth login --web --git-protocol https < /dev/tty || echo "Login did not finish. Run 'gh auth login' later."
    else
      echo "Run 'gh auth login' later to use repo_search."
    fi
  fi
}

main() {
  preflight
  get_app_dir
  install_node
  build_appforge
  install_shim
  CLI="$APP_DIR/dist/server/src/cli.js"
  NODE="$NODE_DIR/bin/node"

  if [ "${APPFORGE_MINIMAL:-}" != "1" ]; then
    failed=0
    "$NODE" "$CLI" setup browser || failed=1
    if [ "${APPFORGE_AUTO_INSTALL:-}" != "1" ] && (exec < /dev/tty) 2>/dev/null; then
      "$NODE" "$CLI" setup models < /dev/tty || failed=1
    else
      "$NODE" "$CLI" setup models || failed=1
    fi
    [ "$failed" = 0 ] || echo "Some downloads failed; retry later with: appforge setup"
  fi
  extras
  if [ "${APPFORGE_NO_REGISTER:-}" != "1" ]; then
    echo ""
    "$NODE" "$CLI" register all || true
  fi
  echo ""
  "$NODE" "$CLI" doctor --fix || true
  echo ""
  echo "Done. Open VS Code (or Claude Code), start a chat in agent mode and ask, e.g.:"
  echo "  'Use AppForge to find an open-source habit tracker I can extend.'"
}

main "$@"
