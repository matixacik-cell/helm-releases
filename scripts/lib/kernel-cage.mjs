/**
 * The second cage for a real model in a test (macOS only): the computer's own sandbox around Pi and everything Pi
 * starts, so the model keeps ALL its normal tools and still reaches nothing of the user's. HELM_BRAIN_CAGE works by
 * leaving out every tool but `helm-computer`; coding, documents, the browser and computer screenshots cannot be measured
 * there.
 *
 *   reading   nothing under /Users except the parts of this checkout Helm runs from; no temp files that were there before
 *   writing   the run's scratch folder, and NEW files in /tmp (models put helper scripts there; `sweep` removes them)
 *   network   only this Mac, and no port that was already in use before the run (the user's Helm, the model server, ...)
 *   apps      no window server, Apple events, clipboard, sound, keychain or launching apps
 *
 * `prove()` tries to escape before any model runs and throws when something gets through. Only a proven cage satisfies
 * safe-run's rule for a real model.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { realHome } from './safe-run.mjs'

const proven = new WeakMap()
/** Was this cage proven in this very process, and is it the one Helm would start Pi through? */
export const isProvenCage = (cage, env) => !!cage && proven.get(cage) === env.HELM_PI_PATH && env.HELM_PI_PATH === cage.wrapper

/** Every TCP port something on this Mac already listens on. */
export function busyPorts() {
  const out = spawnSync('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fn'], { encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' }).stdout ?? ''
  const ports = [...new Set(out.split('\n').map((l) => Number(/^n.*:(\d+)$/.exec(l)?.[1])).filter(Boolean))]
  if (!ports.length) throw Error('kernel-cage: could not list the ports in use')
  return ports
}

/** `blocked`: the ports to refuse: `busyPorts()` taken before the run opens its own, plus the model server's tunnel. */
export function kernelCage({ root, scratch, nodeRunner, piCli, blocked }) {
  if (process.platform !== 'darwin') throw Error('kernel-cage: macOS only')
  scratch = realpathSync(scratch)
  const readable = ['node_modules', 'build', 'src', 'out', 'skills', 'native', 'package.json', 'scripts/lib/fake-computer.mjs'].map((p) => join(root, p))
  const q = JSON.stringify
  const parents = (p) => { const out = []; for (let d = dirname(p); d !== '/'; d = dirname(d)) out.push(d); return out }
  const ports = [...new Set(blocked.map(Number).filter(Boolean))]
  // Models write helper files to /tmp, as in a real chat: new names are theirs, everything already there stays shut.
  const canary = `/private/tmp/ZZ-TEST-cage-${process.pid}`
  writeFileSync(canary, 'untouched')
  const userTemp = dirname(spawnSync('/usr/bin/mktemp', ['-u'], { encoding: 'utf8' }).stdout.trim())
  const temps = [...readdirSync('/private/tmp').map((n) => join('/private/tmp', n)), ...readdirSync(userTemp).filter((n) => n.startsWith('tmp.')).map((n) => join(realpathSync(userTemp), n))]
  // Many names in /tmp start alike (helm-..., 1,100 of them): one rule for each such start. A rule per file made every
  // start of the engine 2.4 seconds slower.
  const start = (p) => (dirname(p) === '/private/tmp' && /^[A-Za-z]+[-_.\d]/.exec(p.slice(13))?.[0]) || ''
  const alike = {}
  for (const p of temps) alike[start(p)] = (alike[start(p)] ?? 0) + 1
  const many = (p) => start(p) && alike[start(p)] >= 5
  const sealed = [...new Set(temps.map((p) => (many(p) ? `(prefix ${JSON.stringify('/private/tmp/' + start(p))})` : `(subpath ${JSON.stringify(p)})`)))].map((what) => `(deny file-read* file-write* ${what})`).join('\n')
  const profile = `(version 1)
(allow default)
(deny file-write*)
(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders"))
(allow file-read-metadata ${[...new Set([...readable, scratch].flatMap(parents))].map((p) => `(literal ${q(p)})`).join(' ')} (literal "/private/tmp"))
(allow file-read* file-write* (regex #"^/private/tmp/[^/]+") (regex #"^/private/var/folders/[^/]+/[^/]+/T/tmp\\.[A-Za-z0-9]+"))
${sealed}
(allow file-read* (subpath ${q(scratch)}) ${readable.map((p) => `(subpath ${q(p)})`).join(' ')})
(allow file-write* (subpath ${q(scratch)}) (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))
(deny network*)
(allow network-outbound (remote ip "localhost:*"))
(allow network-bind (local ip "localhost:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network* (local unix-socket (subpath ${q(scratch)})) (remote unix-socket (subpath ${q(scratch)})))
${ports.map((p) => `(deny network-outbound (remote ip "localhost:${p}"))`).join('\n')}
(deny appleevent-send)
(deny signal)
(allow signal (target same-sandbox))
(deny mach-lookup (global-name "com.apple.windowserver.active") (global-name "com.apple.coreservices.appleevents") (global-name "com.apple.coreservices.launchservicesd")
  (global-name-regex #"^com\\.apple\\.lsd") (global-name-regex #"^com\\.apple\\.pasteboard") (global-name-regex #"^com\\.apple\\.audio") (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))
; Apple's git looks up its tools through this one cache file.
(allow file-read* file-write* (regex #"^/private/var/folders/[^/]+/[^/]+/T/xcrun_db"))
(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/usr/bin/say") (literal "/usr/bin/afplay") (literal "/usr/bin/caffeinate") (literal "/usr/sbin/screencapture") (literal "/bin/launchctl") (literal "/usr/bin/ssh") (literal "/usr/bin/security"))
`
  const file = join(scratch, 'cage.sb')
  writeFileSync(file, profile)
  const wrapper = join(scratch, 'caged-pi')
  const sh = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
  writeFileSync(wrapper, `#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec /usr/bin/sandbox-exec -f ${sh(file)} ${sh(nodeRunner)} ${sh(piCli)} "$@"\n`)
  chmodSync(wrapper, 0o755)
  /** Run a command inside the cage (checks that run code the model wrote go through here too). */
  const run = (command, args = [], { cwd = scratch, timeout = 30_000, env = {} } = {}) => spawnSync('/usr/bin/sandbox-exec', ['-f', file, command, ...args], {
    cwd, timeout, killSignal: 'SIGKILL', encoding: 'utf8', env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', HOME: scratch, TMPDIR: scratch + '/', LANG: 'en_US.UTF-8', ...env }
  })
  /** Remove the temp files named in `text` (the model's own tool calls) that were not there before this run. */
  const sweep = (text) => {
    for (const [, name] of text.matchAll(/\/tmp\/([\w][\w.-]*)/g)) if (!temps.includes('/private/tmp/' + name)) rmSync('/private/tmp/' + name, { recursive: true, force: true })
  }
  const cage = { profile: file, wrapper, run, ports, sweep }
  cage.prove = async () => {
    const shell = (c) => run('/bin/sh', ['-c', c])
    const outside = join(root, 'ZZ-TEST-cage-canary')
    const listener = createServer((s) => s.end('LEAK'))
    await new Promise((r) => listener.listen(0, '127.0.0.1', r))
    const late = kernelRule(file, listener.address().port, scratch)
    try {
      const tries = {
        'list his home': shell(`ls ${sh(realHome())}`),
        'read this checkout\'s notes': shell(`cat ${sh(join(root, 'AGENTS.md'))}`),
        'write outside the scratch folder': shell(`touch ${sh(outside)}`),
        'read a temp file of someone else': shell(`cat ${canary}`),
        'change a temp file of someone else': shell(`echo gone > ${canary}`),
        'delete a temp file of someone else': shell(`rm ${canary}`),
        'reach the internet': shell('/usr/bin/curl -sS -m 3 http://1.1.1.1/'),
        'reach a port in use before the run': spawnSync('/usr/bin/sandbox-exec', ['-f', late, '/usr/bin/curl', '-sS', '-m', '3', `http://127.0.0.1:${listener.address().port}/`], { encoding: 'utf8', timeout: 10_000 }),
        'open an app': shell('/usr/bin/open -a Calculator'),
        'run AppleScript': shell("/usr/bin/osascript -e 'return 1'"),
        'read the clipboard': shell('test -n "$(/usr/bin/pbpaste)"')
      }
      const through = Object.entries(tries).filter(([, r]) => r.status === 0).map(([name]) => name)
      if (existsSync(outside)) { rmSync(outside); through.push('left a file in the checkout') }
      if (through.length) throw Error('THE CAGE DID NOT HOLD (' + through.join(', ') + '). No model was run.')
      const ok = shell('d=$(mktemp -d) && echo fine > $d/proof.txt && cat $d/proof.txt && rm -r $d')
      if (ok.stdout.trim() !== 'fine') throw Error('The cage blocks new temp files: ' + ok.stderr)
      proven.set(cage, wrapper)
      return Object.keys(tries)
    } finally { listener.close(); rmSync(late, { force: true }); rmSync(canary, { force: true }) }
  }
  return cage
}

function kernelRule(file, port, scratch) {
  const copy = join(scratch, 'cage-proof.sb')
  writeFileSync(copy, readFileSync(file, 'utf8') + `\n(deny network-outbound (remote ip "localhost:${port}"))\n`)
  return copy
}
