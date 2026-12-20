#!/usr/bin/env sh
# Wingman installer for Linux and macOS.
#   curl -fsSL https://raw.githubusercontent.com/MaxSpecterZero/wingman/main/scripts/install.sh | sh
#   or, from an unpacked release or a clone: sh scripts/install.sh (installs from that folder)
# Options (env): WINGMAN_HOME (code, default ~/.wingman/app)  WINGMAN_CLIENT (claude | cursor | all …)  WINGMAN_REF (branch/tag)
set -eu

REPO="https://github.com/MaxSpecterZero/wingman"
APP="${WINGMAN_HOME:-$HOME/.wingman/app}"
REF="${WINGMAN_REF:-main}"
BIN="$HOME/.local/bin"
LOCAL=0
if [ -z "${WINGMAN_HOME:-}" ] && [ -f "$0" ]; then
  HERE=$(CDPATH= cd -- "$(dirname -- "$0")/.." 2>/dev/null && pwd || true)
  if [ -n "$HERE" ] && [ -f "$HERE/bin/wingman.mjs" ]; then APP="$HERE"; LOCAL=1; fi
fi

say() { printf '\033[38;5;215m▲\033[0m %s\n' "$*"; }
die() { printf '\033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || die "Node.js 20+ is needed. Install it from https://nodejs.org (or: brew install node / your package manager), then run this again."
MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$MAJOR" -ge 20 ] || die "Node.js $MAJOR found; Wingman needs 20 or newer."

if [ "$LOCAL" = 1 ]; then
  say "installing from this folder: $APP"
elif [ -d "$APP/.git" ]; then
  say "updating $APP"
  git -C "$APP" fetch --quiet --tags origin && git -C "$APP" checkout --quiet "$REF" && git -C "$APP" pull --quiet --ff-only || true
elif command -v git >/dev/null 2>&1; then
  say "downloading Wingman into $APP"
  mkdir -p "$(dirname "$APP")"
  git clone --quiet --depth 1 --branch "$REF" "$REPO" "$APP"
else
  say "git not found: downloading the $REF archive"
  mkdir -p "$APP"
  curl -fsSL "$REPO/archive/$REF.tar.gz" | tar -xz --strip-components=1 -C "$APP"
fi

mkdir -p "$BIN"
cat > "$BIN/wingman" <<EOF
#!/usr/bin/env sh
exec node "$APP/bin/wingman.mjs" "\$@"
EOF
chmod +x "$BIN/wingman"
say "command installed: $BIN/wingman"
case ":$PATH:" in *":$BIN:"*) ;; *) say "add $BIN to your PATH (e.g. echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.profile)";; esac

node "$APP/bin/wingman.mjs" install --client "${WINGMAN_CLIENT:-claude}"
say "next: wingman doctor   ·   wingman providers add deepseek   ·   wingman app"
