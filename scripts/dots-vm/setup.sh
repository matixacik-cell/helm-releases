#!/usr/bin/env bash
# Helm dots on an always-on Linux computer (the "dots computer"). Run ON that computer, as the
# user the dots run as (passwordless sudo), after copying out/dots-vm/app (pack.mjs) to ~/helm-dots/app.
# Safe to run again: every step checks first and only does what is missing.
#
#   Node (current LTS, from nodejs.org, checksum checked) in /usr/local
#   The AI programs Helm drives: Claude Code (official CLI), Codex and Antigravity (agy) as
#   Helm's own copies (the same installer as Settings > Subscriptions), Pi (inside the runner folder)
#   Chromium (Playwright's build + its system libraries) in /opt/helm-dots/browsers, readable by
#   every dot's own user, and Xvfb: each dot's computer is its own user + virtual screen + browser
#   The dot runner as a systemd user service: restarts on a crash, starts at boot (linger)
#
# Logins are NOT done here: each needs the user's own browser (see the end of this script).
set -euo pipefail

DATA="${HELM_DOTS_DATA:-$HOME/helm-dots}"
APP="$DATA/app"
UNIT="$HOME/.config/systemd/user/helm-dots.service"
# Another update may hold the package lock on a new computer: wait for it instead of failing.
APT=(-o DPkg::Lock::Timeout=600)
say() { printf '\n== %s\n' "$*"; }

[ "$(id -u)" -ne 0 ] || { echo "Run this as the dots user, not root."; exit 1; }
sudo -n true 2>/dev/null || { echo "This needs passwordless sudo."; exit 1; }
[ -f "$APP/dots-runner.mjs" ] || { echo "The runner is not in $APP yet (copy out/dots-vm/app there)."; exit 1; }
ARCH="$(uname -m)"
case "$ARCH" in x86_64) NARCH=x64 ;; aarch64|arm64) NARCH=arm64 ;; *) echo "Unsupported CPU: $ARCH"; exit 1 ;; esac

say "System packages"
NEED=()
for p in git curl ca-certificates xz-utils ripgrep jq xvfb xauth fonts-liberation fonts-noto-color-emoji ffmpeg openbox tint2 picom adwaita-icon-theme fonts-inter xfce4-terminal xdotool wmctrl xclip xterm pcmanfm mousepad ristretto feh librsvg2-bin x11-utils dbus-x11 libreoffice-writer; do dpkg -s "$p" >/dev/null 2>&1 || NEED+=("$p"); done
if [ ${#NEED[@]} -gt 0 ]; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get "${APT[@]}" update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get "${APT[@]}" install -y -qq --no-install-recommends "${NEED[@]}"
fi
echo "ok"

say "Node (LTS)"
LTS="$(curl -fsSL https://nodejs.org/dist/index.json | jq -r '[.[] | select(.lts != false)][0].version')"
[ -n "$LTS" ] && [ "$LTS" != null ] || { echo "Could not read Node's release list."; exit 1; }
if [ "$(/usr/local/bin/node -v 2>/dev/null || true)" != "$LTS" ]; then
  TMP="$(mktemp -d)"
  NAME="node-$LTS-linux-$NARCH"
  curl -fsSL -o "$TMP/$NAME.tar.xz" "https://nodejs.org/dist/$LTS/$NAME.tar.xz"
  curl -fsSL -o "$TMP/SHASUMS256.txt" "https://nodejs.org/dist/$LTS/SHASUMS256.txt"
  (cd "$TMP" && grep " $NAME.tar.xz\$" SHASUMS256.txt | sha256sum -c -)
  sudo mkdir -p /usr/local/lib/nodejs
  sudo rm -rf "/usr/local/lib/nodejs/$NAME"
  sudo tar -xJf "$TMP/$NAME.tar.xz" -C /usr/local/lib/nodejs
  for b in node npm npx corepack; do sudo ln -sf "/usr/local/lib/nodejs/$NAME/bin/$b" "/usr/local/bin/$b"; done
  rm -rf "$TMP"
fi
echo "node $(/usr/local/bin/node -v), npm $(/usr/local/bin/npm -v)"
export PATH="/usr/local/bin:$HOME/.local/bin:$PATH"

say "Claude Code (the official CLI)"
if ! command -v claude >/dev/null 2>&1; then
  sudo /usr/local/bin/npm install -g --prefix /usr/local --no-fund --no-audit @anthropic-ai/claude-code >/dev/null \
    || curl -fsSL https://claude.ai/install.sh | bash
fi
echo "claude $(claude --version 2>/dev/null | head -1) at $(command -v claude)"

say "Codex and Antigravity (Helm's own copies)"
node "$APP/dots-runner.mjs" install-clis || echo "(one of them did not install; the line above says which)"

say "Pi (inside the runner)"
[ -f "$APP/build/pi/dist/bundle/cli.js" ] && echo "ok: $APP/build/pi" || { echo "Pi is missing from the runner folder."; exit 1; }

say "Chromium"
# Outside this user's home (0750): each dot runs its browser as its own user, who must be able to read it.
BROWSERS=/opt/helm-dots/browsers
PW_VERSION="${PLAYWRIGHT_VERSION:-$(npm view playwright version 2>/dev/null)}"
if ! ls "$BROWSERS"/chromium-*/chrome-linux*/chrome >/dev/null 2>&1; then
  LOCK="$(mktemp)"; echo 'DPkg::Lock::Timeout "600";' > "$LOCK"
  sudo env PATH="$PATH" APT_CONFIG="$LOCK" npx -y "playwright@$PW_VERSION" install-deps chromium >/dev/null 2>&1 \
    || { rm -f "$LOCK"; echo "The browser's system libraries did not install."; exit 1; }
  rm -f "$LOCK"
  sudo mkdir -p "$BROWSERS"
  sudo env PATH="$PATH" PLAYWRIGHT_BROWSERS_PATH="$BROWSERS" npx -y "playwright@$PW_VERSION" install chromium >/dev/null 2>&1 \
    || { echo "The browser did not download."; exit 1; }
  sudo chmod -R a+rX /opt/helm-dots
fi
CHROME="$(ls -d "$BROWSERS"/chromium-*/chrome-linux*/chrome 2>/dev/null | sort -V | tail -1)"
[ -n "$CHROME" ] || { echo "Chromium did not install."; exit 1; }
mkdir -p "$DATA"
ln -sf "$CHROME" "$DATA/chromium"
echo "$("$CHROME" --headless=new --no-sandbox --version 2>/dev/null || echo chromium) at $DATA/chromium"

say "The command"
# /usr/local/bin: on PATH for a one-shot `ssh host helm-dots pair` too (~/.local/bin is only for login shells).
sudo ln -sf "$APP/helm-dots" /usr/local/bin/helm-dots
rm -f "$HOME/.local/bin/helm-dots"
echo "helm-dots -> $APP/helm-dots ($(cat "$APP/VERSION"))"

say "The service (systemd, this user)"
mkdir -p "$(dirname "$UNIT")"
cat > "$UNIT.new" <<EOF
[Unit]
Description=Helm dots (the dot runner)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$DATA
Environment=HELM_DOTS_DATA=$DATA
Environment=HELM_DOTS_APP=$APP
# Written by the app when it set this computer up itself: listen on 127.0.0.1 only (docs/HANDOFF-hero-computer.md).
EnvironmentFile=-$DATA/runner.env
Environment=PATH=/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin
ExecStart=/usr/local/bin/node $APP/dots-runner.mjs serve
Restart=always
RestartSec=5
# Stop cleanly: running turns end, chats are saved.
KillSignal=SIGTERM
TimeoutStopSec=30

[Install]
WantedBy=default.target
EOF
if ! cmp -s "$UNIT.new" "$UNIT" 2>/dev/null; then mv "$UNIT.new" "$UNIT"; else rm "$UNIT.new"; fi
loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q yes || sudo loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable helm-dots.service >/dev/null 2>&1
systemctl --user restart helm-dots.service
sleep 3
systemctl --user --no-pager --lines=0 status helm-dots.service | head -5
journalctl --user -u helm-dots --no-pager -n 5 -o cat || true

say "Done. What is signed in:"
node "$APP/dots-runner.mjs" clis | jq '{claude: .claude, codex: .codex, agy: .agy, subscriptions: .subscriptions}' || true
CODEX="$(node "$APP/dots-runner.mjs" clis | jq -r '.codex // empty')"
cat <<EOF

Logins (each once, by the user, in a terminal on this computer; never an API key):
  Claude (Max):  claude auth login            (open the link, sign in, paste the code back)
  ChatGPT:       $CODEX login --device-auth
  Check:         helm-dots clis
Pair Helm on the Mac or the iPhone: helm-dots pair
EOF
