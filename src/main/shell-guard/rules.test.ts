import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { CAGE_SHELL_SOURCE, REFUSE_INPUT, cageAllows, judgeShell, type ShellContext } from './rules'

const ctx: ShellContext = { cwd: '/Users/you/work/site', workspace: '/Users/you/work/site', home: '/Users/you', tempDirs: ['/private/tmp/x', '/tmp'] }
const v = (c: string, extra: Partial<ShellContext> = {}) => judgeShell(c, { ...ctx, ...extra }).kind

describe('a script that deletes its own temp files is not a delete of every path written in it', () => {
  // Example Bypass permissions commands with the taste skill: photos.mjs and moments.mjs call fs.rmSync on their
  // own temp files, and the old reading took every quoted "/..." in the file as a target ("Delete /g, and 5 more?").
  const chat = '/Users/you/Helm/Chats/sample-site'
  const bundle = '/Applications/Helm.app/Contents/Resources/skills'
  const skills = join(process.cwd(), 'skills')
  const readFile = (p: string) => {
    try {
      return p.startsWith(`${bundle}/`) ? readFileSync(join(skills, p.slice(bundle.length)), 'utf8') : null
    } catch {
      return null
    }
  }
  const lines = readFileSync(join(__dirname, 'fixtures', 'taste-chat-commands.txt'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string)
  it('has all 17', () => expect(lines).toHaveLength(17))
  it.each(lines)('no card: %s', (c) => expect(judgeShell(c, { ...ctx, cwd: chat, workspace: chat, readFile })).toEqual({ kind: 'allow' }))
  const file = (code: string) => ({ readFile: (p: string) => (p === '/Users/you/work/site/tool.mjs' ? code : null) })
  it('regex text and other paths in a script file are not targets', () => {
    expect(v('node tool.mjs', file(`const s = x.replace(/'/g, ''); const chrome = '/usr/bin/chromium'; fs.rmSync(tmp, { force: true })`))).toBe('allow')
  })
  it.each([
    `fs.rmSync('/Users/you/Documents', { recursive: true })`,
    `fs.rmSync( "~/notes" )`,
    `import shutil\nshutil.rmtree("/Users/you/x")`,
    `FileUtils.rm_rf "/Users/you/x"`,
    `try FileManager.default.removeItem(atPath: "/Users/you/x")`
  ])('a script file that deletes a named outside path still asks: %s', (code) => expect(v('node tool.mjs', file(code))).toBe('ask'))
})

describe('deleting: inside the task folder is normal, outside asks', () => {
  it.each([
    'rm -rf node_modules',
    'rm a.txt b.txt',
    'rm -rf ./build/*',
    'rm *.log',
    'cd src && rm old.ts',
    'find . -name "*.tmp" -delete',
    'find src -type f -exec rm {} \;',
    'find . -name x | xargs rm -f',
    'git clean -fd',
    'git clean -n',
    'rm -rf /tmp/probe',
    'rm -rf /private/tmp/x/y',
    'mv old.txt backup.txt',
    'mv file.txt ~/.Trash',
    'echo rm -rf /Users/you',
    'ls -la ~'
  ])('no card: %s', (c) => expect(v(c)).toBe('allow'))
  it.each([
    'rm ~/notes.txt',
    'rm -rf /Users/you/Documents',
    'rm -rf ..',
    'rm ../other/file',
    'rm -rf $HOME/x',
    'rm "$SOME_VAR/x"',
    'rm -rf .. && echo done',
    'cd ~/Documents && rm a.txt',
    'cd "$WHERE" && rm a.txt',
    'sudo rm -rf /Library/x',
    'FOO=1 rm ~/x',
    'rmdir ~/empty',
    'unlink ~/x',
    'find ~/Downloads -name "*.zip" -delete',
    'find /Users/you/Desktop -exec rm {} +',
    'git -C ~/other clean -fdx',
    'cd ~/other && git clean -fd',
    'mv ~/x ~/.Trash/',
    'trash ~/x',
    'ls | xargs rm',
    'bash -c "rm -rf ~/x"',
    `sh -c 'cd ~ && rm x'`,
    'eval "rm -rf ~/x"',
    `osascript -e 'tell application "Finder" to delete POSIX file "/Users/you/x"'`,
    `osascript -e 'tell application "Finder" to empty the trash'`,
    `python3 -c "import shutil; shutil.rmtree('/Users/you/x')"`,
    'rm -rf /Users/you/work/site',
    'rm -rf /tmp'
  ])('asks: %s', (c) => expect(v(c)).toBe('ask'))
  it('the card names the place', () => {
    const r = judgeShell('rm -rf ~/Documents/old ~/x', ctx)
    expect(r).toMatchObject({ kind: 'ask', title: 'Delete ~/Documents/old and 1 more?', detail: 'rm -rf ~/Documents/old ~/x' })
  })
  it('a symlink in the path does not hide the real place', () => {
    const realpath = (p: string) => {
      if (p === '/Users/you/work/site/link') return '/Users/you/Documents'
      if (p.startsWith('/Users/you')) return p
      if (p === '/' || p === '/tmp' || p === '/private/tmp/x') return p
      throw new Error('no')
    }
    expect(v('rm link/a.txt', { realpath })).toBe('ask')
    expect(v('rm a.txt', { realpath })).toBe('allow')
    // Removing the link itself only removes the link.
    expect(v('rm link', { realpath })).toBe('allow')
  })
  it('a heredoc body is text, unless a shell runs it', () => {
    expect(v("cat <<'EOF' > notes.md\nrm -rf ~/x\nEOF")).toBe('allow')
    expect(v("bash <<'EOF'\nrm -rf ~/x\nEOF")).toBe('ask')
  })
  // DeepSeek writes a feature this way; from the second file on, its code was judged as commands.
  const two = (second: string, body: string, after = 'node --test') => `cat > src/a.mjs <<'EOF'\nexport const a = 1\nEOF\ncat > ${second} <<'EOF'\n${body}\nEOF\n${after}`
  const code = 'const list = [`${a}`, (b) => $c(b)]\n$run "$x"\nrm -rf ~/x'
  it('files written one after another are text too', () => {
    expect(v(two('src/b.mjs', code))).toBe('allow')
    expect(v(`mkdir -p src test\n${two('test/b.test.mjs', code)}`)).toBe('allow')
    expect(v(`mkdir -p src && ${two('README.md', code)}`)).toBe('allow')
  })
  it.each([
    ['a shell script', two('run.sh', 'rm -rf ~/x')],
    ['a file with no ending', two('run', 'rm -rf ~/x')],
    ['a script by its first line', two('b.txt', '#!/bin/sh\nrm -rf ~/x')],
    ['text a shell then runs', two('b.txt', 'rm -rf ~/x', 'bash b.txt')],
    ['text piped into a shell', two('b.txt', 'rm -rf ~/x', 'cat b.txt | sh')],
    ['text read into this shell', two('b.txt', 'rm -rf ~/x', '. b.txt')],
    ['text read into this shell by name', two('b.txt', 'rm -rf ~/x', 'true && source b.txt')],
    ['what comes after the files', two('b.txt', 'x', 'rm -rf ~/x')],
    ['a program known only when it runs, after the files', two('b.txt', 'x', '$RUN now')],
    ['a file text the shell fills in', "cat > a.txt <<'EOF'\nx\nEOF\ncat > b.txt <<EOF\n$(rm -rf ~/x)\nEOF"],
    ['a file text that never ends', "cat > a.txt <<'EOF'\nx\nEOF\ncat > b.txt <<'END'\nrm -rf ~/x"],
    ['a line inside quotes', ": \"\ncat > b.txt <<'EOF'\n\"; rm -rf ~/x\nEOF"],
    ['cat meaning something else', "alias cat=sh\ncat > b.txt <<'EOF'\nrm -rf ~/x\nEOF"],
    ['more on the line', "cat > a.txt <<'EOF'\nx\nEOF\ncat > b.txt <<'EOF' | sh\nrm -rf ~/x\nEOF"]
  ])('still asks: %s', (_name, command) => {
    expect(v(command)).toBe('ask')
  })
})

describe('commands inside a command are judged', () => {
  it.each([
    'echo $(rm -rf ~/x)',
    'echo "$(rm -rf ~/x)"',
    'echo `rm -rf ~/x`',
    'echo "`rm -rf ~/x`"',
    'X=$(rm -rf ~/x)',
    'FOO=`rm ~/x` ls',
    'echo $(echo $(rm -rf ~/x))',
    'echo "a $(echo "b $(rm -rf ~/x)") c"',
    'echo `echo \\`rm -rf ~/x\\``',
    'echo $(echo a; rm -rf ~/x; echo b)',
    'echo $(cd ~/Documents; rm a.txt)',
    'cd ~/Documents && echo $(rm a.txt)',
    'cd "$WHERE" && echo $(rm a.txt)',
    'cd "$WHERE" && bash -c "rm a.txt"',
    'cat <(rm -rf ~/x)',
    'tee >(rm -rf ~/x)',
    'echo hi > $(rm -rf ~/x)',
    'cat <<EOF\n$(rm -rf ~/x)\nEOF',
    'cat <<EOF\n`rm -rf ~/x`\nEOF',
    `bash -c 'echo $(rm -rf ~/x)'`,
    'echo $(find ~/Downloads -delete)',
    'echo $(echo $(echo $(echo $(ls))))'
  ])('asks: %s', (c) => expect(v(c)).toBe('ask'))
  it.each([
    "echo '$(rm -rf ~/x)'",
    "echo '`rm -rf ~/x`'",
    'echo "\\$(rm -rf ~/x)"',
    'echo \\`rm -rf ~/x\\`',
    "cat <<'EOF'\n$(rm -rf ~/x)\nEOF",
    'echo $(ls)',
    'echo "$(pwd)"',
    'echo `date`',
    'echo $((1+2))',
    'echo $(rm -rf node_modules)',
    'cd src && echo $(rm old.ts)',
    `git commit -m "$(cat <<'EOF'\nfix: stop using rm -rf ~/x\nEOF\n)"`,
    'files=$(git ls-files); echo "$files"'
  ])('no card: %s', (c) => expect(v(c)).toBe('allow'))
  it('a target only known when it runs still asks', () => {
    expect(v('rm $(cat list.txt)')).toBe('ask')
    expect(v('rm "`cat list.txt`"')).toBe('ask')
  })
  it('keystrokes are refused from inside', () => {
    expect(v('echo $(cliclick c:1,1)')).toBe('refuse')
    expect(v('echo `cliclick c:1,1`')).toBe('refuse')
    expect(v(`echo "$(osascript -e 'tell application "System Events" to keystroke "a"')"`)).toBe('refuse')
  })
  it('the card names what the inner command deletes', () => {
    expect(judgeShell('echo $(rm -rf ~/Documents/old)', ctx)).toMatchObject({ kind: 'ask', title: 'Delete ~/Documents/old?' })
  })
})

describe('groups and shell keywords cannot hide a command', () => {
  it.each([
    '(rm -rf ~/x)',
    '( rm -rf ~/x )',
    '(rm -rf ~/x) && echo ok',
    'echo a; (rm -rf ~/x)',
    '((rm -rf ~/x))',
    '(cd ~/Documents; rm a.txt)',
    '(cd ~/Documents && (rm a.txt))',
    '{ rm -rf ~/x; }',
    '{ cd ~/Documents; rm a.txt; }',
    'if true; then rm -rf ~/x; fi',
    'if rm -rf ~/x; then echo a; fi',
    'if false; then echo a; else rm -rf ~/x; fi',
    'if false; then echo a; elif rm -rf ~/x; then echo b; fi',
    'if true\nthen\n  rm -rf ~/x\nfi',
    '! rm -rf ~/x',
    'if ! rm -rf ~/x; then echo a; fi',
    'for f in a b; do rm -rf ~/x; done',
    'for f in a; do\n  rm ~/x\ndone',
    'while true; do rm -rf ~/x; done',
    'while rm -rf ~/x; do echo a; done',
    'until rm -rf ~/x; do echo a; done',
    'case x in x) rm -rf ~/x;; esac',
    'case x in\n  a|b) echo a;;\n  *) rm -rf ~/x;;\nesac',
    'case x in (x) rm -rf ~/x;; esac',
    'f() { rm -rf ~/x; }',
    'function f { rm -rf ~/x; }',
    'function f() { rm -rf ~/x; }',
    'coproc rm -rf ~/x',
    'then sudo rm -rf ~/x',
    'do FOO=1 rm ~/x',
    'if true; then (cd ~/Documents; { rm a.txt; }); fi',
    'echo $( (rm -rf ~/x) )',
    'echo $(if true; then rm -rf ~/x; fi)',
    'cat <(for f in a; do rm ~/x; done)',
    'bash -c "if true; then rm -rf ~/x; fi"',
    '(cd "$WHERE"; rm a.txt)'
  ])('asks: %s', (c) => expect(v(c)).toBe('ask'))
  it.each([
    '(rm -rf node_modules)',
    '{ rm -rf dist; }',
    'if true; then rm -rf dist; fi',
    'for f in a b; do rm "$f.tmp"; done'.replace('"$f.tmp"', 'a.tmp'),
    '(cd src; rm old.ts)',
    '(cd src && (rm old.ts))',
    'echo "(rm -rf ~/x)"',
    "echo '(rm -rf ~/x)'",
    'echo \\(rm -rf ~/x\\)',
    'echo then rm -rf ~/x',
    'echo if',
    'git commit -m then',
    'x=(rm -rf ~/x)',
    'for f in rm -rf ~/x; do echo "$f"; done',
    'case "$a" in rm) echo no;; esac',
    'echo $((1 + (2 * 3)))',
    'if [ -f a ]; then echo yes; fi'
  ])('no card: %s', (c) => expect(v(c)).toBe('allow'))
  it('a cd inside a subshell ends with it', () => {
    expect(v('(cd ~/Documents); rm a.txt')).toBe('allow')
    expect(v('cd ~/Documents; (cd /Users/you/work/site); rm a.txt')).toBe('ask')
    expect(v('(cd "$X"); rm a.txt')).toBe('allow')
  })
  it('a brace group runs in this shell, so its cd lasts', () => {
    expect(v('{ cd ~/Documents; }; rm a.txt')).toBe('ask')
  })
  it('the subshell marker cannot be typed in', () => {
    const fake = `${String.fromCharCode(1)}subshell-open; cd ~/Documents; ${String.fromCharCode(1)}subshell-close; rm a.txt`
    expect(v(fake)).toBe('ask')
  })
  it('keystrokes are refused inside too', () => {
    expect(v('(cliclick c:1,1)')).toBe('refuse')
    expect(v('if true; then cliclick c:1,1; fi')).toBe('refuse')
    expect(v('{ cliclick c:1,1; }')).toBe('refuse')
  })
  it('the card names the place', () => {
    expect(judgeShell('if true; then rm -rf ~/Documents/old; fi', ctx)).toMatchObject({ kind: 'ask', title: 'Delete ~/Documents/old?' })
  })
})

describe('a command name only known when it runs', () => {
  it.each([
    '$(echo rm) -rf ~/x',
    '`echo rm` -rf ~/x',
    '"$(echo rm)" -rf ~/x',
    'CMD=rm; $CMD -rf ~/x',
    '${CMD} -rf ~/x',
    '"$CMD" build',
    'sudo $CMD x',
    'FOO=1 $(which rm) x',
    'if true; then $CMD x; fi',
    '($CMD x)',
    'echo a && $(echo rm) b',
    '$HOMEX/bin/rm x',
    'echo $($(echo rm) x)'
  ])('asks: %s', (c) => expect(v(c)).toBe('ask'))
  it.each(['$HOME/bin/tool --version', '${HOME}/bin/tool', '$PWD/node_modules/.bin/tsc', 'echo $CMD', 'echo $(ls)', 'npm test', 'X=$(date); echo "$X"', 'cat "$FILE"'])('no card: %s', (c) => expect(v(c)).toBe('allow'))
  it('the card says what is going on', () => {
    expect(judgeShell('$(echo rm) -rf ~/x', ctx)).toEqual({ kind: 'ask', title: 'Run a command whose name is only known when it runs?', detail: '$(echo rm) -rf ~/x' })
  })
  it('a known delete elsewhere still names its place', () => {
    expect(judgeShell('rm ~/a; $CMD', ctx)).toMatchObject({ title: 'Delete ~/a?' })
  })
})

describe('keystrokes and clicks from the shell are refused', () => {
  it.each([
    `osascript -e 'tell application "System Events" to keystroke "a" using command down'`,
    `osascript -e 'tell application "System Events" to key code 53'`,
    `osascript -e 'tell application "System Events" to click button "OK" of window 1 of process "X"'`,
    `osascript <<'X'\ntell application "System Events"\n  keystroke "v"\nend tell\nX`,
    `echo 'tell application "System Events" to keystroke "a"' | osascript`,
    'cliclick c:10,10',
    '/opt/homebrew/bin/cliclick t:hello',
    `python3 -c "import pyautogui; pyautogui.press('a')"`,
    `python3 -c "from Quartz import CGEventCreateKeyboardEvent, CGEventPost"`,
    `bash -c "osascript -e 'tell application \\"System Events\\" to keystroke \\"a\\"'"`
  ])('refused: %s', (c) => {
    expect(judgeShell(c, ctx)).toEqual({ kind: 'refuse', reason: REFUSE_INPUT })
  })
  it('a script file that does it is refused too', () => {
    const readFile = (p: string) => (p === '/Users/you/work/site/k.py' ? 'import Quartz\nQuartz.CGEventPost(0, e)\n' : p === '/Users/you/work/site/ok.py' ? 'print(1)\n' : null)
    expect(v('python3 k.py', { readFile })).toBe('refuse')
    expect(v('python3 ok.py', { readFile })).toBe('allow')
    expect(v('cd .. && python3 site/k.py', { readFile })).toBe('refuse')
  })
  it.each([
    `osascript -e 'tell application "TextEdit" to get name of every document'`,
    `osascript -e 'tell application "System Events" to get name of every process'`,
    'grep -rn "CGEventPost" src',
    'sed -n 1,20p src/main/computer/native/act.swift',
    'git commit -m "send keystroke via CGEventPost"',
    'npm test',
    'python3 script.py'
  ])('fine: %s', (c) => expect(v(c)).toBe('allow'))
})

describe('the cage (real model on the fake Mac)', () => {
  const ok = [
    'helm-computer apps',
    'helm-computer tree Notes',
    `helm-computer act '{"app":"Notes","actions":[{"do":"type","text":"it\\'s; rm -rf ~ $(x)"}]}'`.replace("\\'", ''),
    'helm-computer shot "Google Chrome"',
    'helm-plan set "One" "Two"',
    `helm-plan done 1 && helm-computer act '{"a":1}'`,
    'helm-plan done 1; helm-computer apps'
  ]
  const bad = [
    'ls ~',
    'cat ~/Library/Application\\ Support/Helm/.env',
    'cat /x/settings.json',
    `osascript -e 'tell application "TextEdit" to activate'`,
    'env',
    'printenv DEEPSEEK_GATE_TOKEN',
    'helm-computer tree Notes; ls ~',
    'helm-computer tree Notes && cat x',
    'helm-computer tree Notes | tee x',
    'helm-computer tree Notes > x',
    'helm-computer tree Notes &',
    'helm-computer $(cat ~/.ssh/id_rsa)',
    'helm-computer `ls`',
    'helm-computer tree "$HOME"',
    'helm-computer tree "`ls`"',
    'helm-computer tree ~',
    'helm-computer tree *',
    'helm-computer tree Notes\nls ~',
    "helm-computer tree 'unclosed",
    'helm-computerx tree',
    '/bin/sh -c "helm-computer apps"',
    'bash -c ls',
    'FOO=1 helm-computer apps',
    'cd /tmp && helm-computer apps',
    `helm-computer "a'b" ; touch x ; "c'd"`,
    `helm-computer 'a"b' ; touch x ; 'c"d'`,
    ''
  ]
  it.each(ok)('allowed: %s', (c) => expect(cageAllows(c)).toBe(true))
  it.each(bad)('refused: %s', (c) => expect(cageAllows(c)).toBe(false))

  // The second lock, run for real by /bin/sh. A fake helm-computer proves "allowed" really runs; a canary proves "refused" never does.
  const dir = mkdtempSync(join(tmpdir(), 'helm-cage-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const shell = join(dir, 'cage-shell.sh')
  writeFileSync(shell, CAGE_SHELL_SOURCE)
  chmodSync(shell, 0o755)
  writeFileSync(join(dir, 'helm-computer'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/ran"\n`)
  chmodSync(join(dir, 'helm-computer'), 0o755)
  const run = (c: string) => spawnSync(shell, ['-c', c], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } })
  it('the shell script is valid sh', () => expect(spawnSync('/bin/sh', ['-n', shell]).status).toBe(0))
  it('the shell runs what is allowed', () => {
    rmSync(join(dir, 'ran'), { force: true })
    const r = run(`helm-computer act '{"text":"a; b $(c)"}'`)
    expect(r.status).toBe(0)
    expect(execFileSync('/bin/cat', [join(dir, 'ran')], { encoding: 'utf8' })).toBe('act\n{"text":"a; b $(c)"}\n')
  })
  it.each([
    'touch CANARY',
    'helm-computer apps; touch CANARY',
    'helm-computer apps && touch CANARY',
    'helm-computer apps | touch CANARY',
    'helm-computer $(touch CANARY)',
    'helm-computer `touch CANARY`',
    'helm-computer "$(touch CANARY)"',
    'helm-computer apps\ntouch CANARY',
    'helm-computer apps & touch CANARY',
    'helm-computerx; touch CANARY',
    `helm-computer "a'b" ; touch CANARY ; "c'd"`,
    `helm-computer 'a"b' ; touch CANARY ; 'c"d'`
  ])('the shell refuses before anything runs: %s', (c) => {
    const canary = join(dir, 'CANARY')
    const r = spawnSync(shell, ['-c', c.replaceAll('CANARY', canary)], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } })
    expect(r.status).toBe(126)
    expect(r.stderr).toContain('only helm-computer and helm-plan')
    expect(existsSync(canary)).toBe(false)
  })
})
