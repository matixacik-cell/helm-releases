/**
 * What runs on the Heroes' computer while it is set up, as bash. Everything a person or a server can choose stays out
 * of these texts: the only things filled in are our own public key, a checksum and numbers, each checked first.
 * scripts/dots-vm/setup.sh (inside the uploaded program) does the installing itself.
 */

/** The account Tinihero makes there. The Heroes' program runs as it; the person's own account is left alone. */
export const HERO_USER = 'heroes'

/** Read-only: what kind of computer this is. One `name=value` per line. */
export const LOOK = `
os=; ver=; [ -r /etc/os-release ] && . /etc/os-release && os=$ID && ver=$VERSION_ID
echo "os=$os"; echo "version=$ver"; echo "arch=$(uname -m)"
echo "memory=$(awk '/^MemTotal:/{print $2}' /proc/meminfo 2>/dev/null)"
echo "disk=$(df -Pk /home 2>/dev/null | awk 'NR==2{print $4}')"
echo "uid=$(id -u)"
[ -d /run/systemd/system ] && echo systemd=yes
command -v sudo >/dev/null 2>&1 && echo sudo=yes
sudo -n true >/dev/null 2>&1 && echo free=yes
echo "heroes=$(readlink /usr/local/bin/helm-dots 2>/dev/null)"
echo end=yes
`

export interface Look {
  os: string
  version: string
  arch: string
  memoryMb: number
  diskGb: number
  root: boolean
  sudo: boolean
  /** sudo without a password. */
  free: boolean
  systemd: boolean
  /** Where an earlier Heroes program sits, if there is one. */
  heroes: string
}

export function readLook(out: string): Look | null {
  const v = Object.fromEntries(out.split('\n').flatMap((l) => {
    const m = /^([a-z]+)=(.*)$/.exec(l.trim())
    return m ? [[m[1]!, m[2]!.slice(0, 200)]] : []
  }))
  if (v.end !== 'yes') return null
  return {
    os: v.os ?? '', version: v.version ?? '', arch: v.arch ?? '',
    memoryMb: Math.round(Number(v.memory) / 1024) || 0, diskGb: Math.floor(Number(v.disk) / 1024 / 1024) || 0,
    root: v.uid === '0', sudo: v.sudo === 'yes', free: v.free === 'yes', systemd: v.systemd === 'yes', heroes: v.heroes ?? ''
  }
}

/** What is wrong with it, in plain words (null = fine). */
export function judge(l: Look | null, hasPassword: boolean): string | null {
  const need = 'Heroes need Ubuntu 22.04 or newer, or Debian 12 or newer.'
  if (!l) return `Tinihero could not read what kind of computer this is. ${need}`
  const version = parseFloat(l.version)
  if (l.os !== 'ubuntu' && l.os !== 'debian') return `This computer runs ${/^[\w.-]{1,30}$/.test(l.os) ? l.os : 'something else'}. ${need}`
  if (!(version >= (l.os === 'ubuntu' ? 22.04 : 12))) return `This computer runs an old ${l.os === 'ubuntu' ? 'Ubuntu' : 'Debian'} (${Number.isFinite(version) ? version : 'unknown version'}). ${need}`
  if (!['x86_64', 'aarch64', 'arm64'].includes(l.arch)) return 'This computer has a processor Heroes cannot use. They need a 64 bit Intel, AMD or ARM one.'
  if (!l.systemd) return 'This is a container, not a full computer. Heroes need a real or virtual server.'
  if (l.memoryMb < 1800) return `This computer has ${(l.memoryMb / 1024).toFixed(1)} GB of memory. Heroes need at least 2 GB, 4 GB is better.`
  if (l.heroes && !l.heroes.startsWith(`/home/${HERO_USER}/`)) return 'Heroes already live on this computer, set up by hand. Pair with it in Settings > Heroes instead.'
  if (l.diskGb < 10 && !l.heroes) return `This computer has ${l.diskGb} GB of free disk space. Heroes need at least 10 GB.`
  if (!l.root && !l.sudo) return 'This user may not install programs there. Use the root user, or one that may use sudo.'
  if (!l.root && !l.free && !hasPassword) return 'This user needs a password to install programs. Go back and sign in with the password.'
  return null
}

/** As root: the `heroes` account with our key. Safe to run again. Never touches how SSH itself is set up. */
export function prepareScript(publicKey: string): string {
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]{60,100}( tinihero)?$/.test(publicKey)) throw new Error('Tinihero’s key is damaged.')
  return `
set -eu
export DEBIAN_FRONTEND=noninteractive
U=${HERO_USER}; H=/home/$U
if command -v cloud-init >/dev/null 2>&1; then timeout 300 cloud-init status --wait >/dev/null 2>&1 || true; fi
if id "$U" >/dev/null 2>&1; then
  [ "$(getent passwd "$U" | cut -d: -f5)" = tinihero ] || { echo taken; exit 21; }
else
  useradd --create-home --home-dir "$H" --shell /bin/bash --comment tinihero "$U"
fi
# No password at all: this account opens only with the key.
usermod -p '*' "$U"
chmod 750 "$H"
N=
for p in sudo curl ca-certificates libpam-systemd dbus-user-session; do dpkg -s "$p" >/dev/null 2>&1 || N="$N $p"; done
if [ -n "$N" ]; then
  apt-get -o DPkg::Lock::Timeout=600 update -qq
  apt-get -o DPkg::Lock::Timeout=600 install -y -qq --no-install-recommends $N
fi
umask 077
T=$(mktemp)
echo "$U ALL=(ALL) NOPASSWD:ALL" > "$T"
visudo -cqf "$T"
install -m 0440 -o root -g root "$T" /etc/sudoers.d/tinihero-heroes
rm -f "$T"
install -d -m 0700 -o "$U" -g "$U" "$H/.ssh"
K='${publicKey}'
grep -qxF "$K" "$H/.ssh/authorized_keys" 2>/dev/null || printf '%s\\n' "$K" >> "$H/.ssh/authorized_keys"
chown "$U:$U" "$H/.ssh/authorized_keys"
chmod 600 "$H/.ssh/authorized_keys"
loginctl enable-linger "$U"
echo prepared
`
}

const sum = (sha: string): string => {
  if (!/^[a-f0-9]{64}$/.test(sha)) throw new Error('Bad checksum.')
  return sha
}

/** As `heroes`: "have" when this very program is already unpacked, else how many bytes of it have arrived. */
export const haveScript = (sha: string): string => `
mkdir -p "$HOME/helm-dots" && cd "$HOME/helm-dots" || exit 1
[ "$(cat app/ARCHIVE 2>/dev/null)" = ${sum(sha)} ] && { echo have; exit 0; }
stat -c %s "app-${sha.slice(0, 12)}.part" 2>/dev/null || echo 0
`

/** The rest of the file arrives on stdin and is added at the end. */
export const appendScript = (sha: string, from: number): string => `
set -e; umask 077; cd "$HOME/helm-dots"; P="app-${sum(sha).slice(0, 12)}.part"
touch "$P"; truncate -s ${Math.max(0, Math.floor(from))} "$P"; cat >> "$P"
`

/** Checked first, then swapped in as a whole, so a half program never runs. */
export const unpackScript = (sha: string): string => `
set -e; cd "$HOME/helm-dots"; P="app-${sum(sha).slice(0, 12)}.part"
echo "${sha}  $P" | sha256sum -c --status - || { rm -f "$P"; echo damaged; exit 22; }
rm -rf app.new; mkdir app.new; tar -xzf "$P" -C app.new --no-same-owner
echo ${sha} > app.new/ARCHIVE
rm -rf app.old; [ -d app ] && mv app app.old; mv app.new app; rm -rf app.old app-*.part
echo unpacked
`

/** What the program there should know: it listens only on that computer itself, and whose Heroes they are. */
export function runnerEnv(owner: string): string {
  const name = owner.normalize('NFC').replace(/[^\p{L}\p{N} .-]/gu, '').trim().slice(0, 60)
  return ['HELM_DOTS_HOST=127.0.0.1', 'HELM_DOTS_NAME="Heroes computer"', ...(name ? [`HELM_DOTS_OWNER="${name}"`] : []), ''].join('\n')
}
export const ENV_SCRIPT = 'set -e; umask 077; cd "$HOME/helm-dots"; cat > runner.env.new; mv runner.env.new runner.env'

/**
 * Starts the installer so that it carries on when this computer sleeps or the line drops. One at a time (the lock);
 * a finished install of the same program is not run again.
 */
export const installScript = (sha: string): string => `
set -e; umask 077; cd "$HOME/helm-dots"; mkdir -p setup
[ "$(cat setup/done 2>/dev/null)" = ${sum(sha)} ] && { echo installed; exit 0; }
flock -n setup/lock true || { echo running; exit 0; }
cat > setup/run.sh <<'RUN'
cd "$HOME/helm-dots" || exit 1
# Waits a moment: a look at the lock (followScript) holds it for an instant.
exec 9>setup/lock; flock -w 10 9 || exit 0
# Started twice in a row (the app was closed and opened again): the second one has nothing left to do.
[ -f setup/done ] && cmp -s setup/done app/ARCHIVE && { echo 0 > setup/exit; exit 0; }
rm -f setup/exit; : > setup/log
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
bash app/setup.sh > setup/log 2>&1 < /dev/null 9>&-
code=$?
[ "$code" = 0 ] && cp app/ARCHIVE setup/done
echo "$code" > setup/exit
RUN
rm -f setup/exit
nohup setsid bash setup/run.sh > /dev/null 2>&1 < /dev/null &
# Only say so once it really runs (or already ended), so "nobody holds the lock" later means it was cut off.
for i in $(seq 100); do [ -f setup/exit ] && break; flock -n setup/lock true || break; sleep 0.1; done
echo started
`

/** First line: busy|idle, the exit code or "-"; then what the installer wrote since \`from\`. */
export const followScript = (from: number): string => `
cd "$HOME/helm-dots" || exit 1
if flock -n setup/lock true; then s=idle; else s=busy; fi
echo "$s $(cat setup/exit 2>/dev/null || echo -)"
tail -c +${Math.max(0, Math.floor(from)) + 1} setup/log 2>/dev/null | head -c 200000
`

/** setup.sh's own headings, in plain words, and how far along each one is. */
const HEADINGS: [RegExp, string, number][] = [
  [/^System packages/, 'Installing the basics', 0.02],
  [/^Node/, 'Installing Node', 0.35],
  [/^Claude Code/, 'Installing Claude', 0.45],
  [/^Codex/, 'Installing ChatGPT’s program', 0.55],
  [/^Pi/, 'Installing the program for API keys', 0.68],
  [/^Chromium/, 'Installing the browser', 0.7],
  [/^The command/, 'Putting it together', 0.94],
  [/^The service/, 'Starting it', 0.96],
  [/^Done/, 'Almost there', 0.99]
]

/** Where the installer is, from everything it wrote so far. */
export function installProgress(log: string): { line: string; part: number } {
  let now = { line: 'Starting the installer', part: 0 }
  for (const m of log.matchAll(/^== (.+)$/gm)) {
    const h = HEADINGS.find(([re]) => re.test(m[1]!))
    if (h) now = { line: h[1], part: h[2] }
  }
  return now
}

/** The installer's last words, safe to show: no control characters, one short line. */
export function lastWords(log: string): string {
  const lines = log.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/[^\P{C}\n]/gu, '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('=='))
  return (lines.at(-1) ?? '').slice(0, 200)
}
