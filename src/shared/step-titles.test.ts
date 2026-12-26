import { describe, expect, it } from 'vitest'
import { browserCommandTitle, commandTitle, describeCommand, shellTokens, shortCommand, urlTitle, webCommandTitle, webToolTitle } from './step-titles'
import * as titles from './step-titles'

/** Real commands from DeepSeek and Claude chats (the yapfast question and others), with the title each should get. */
const CASES: Array<[string, string]> = [
  // The yapfast chat that "felt too much" (DeepSeek, before this change).
  ['curl -s -m 20 https://api.github.com/repos/yapfast/yapfast | head -60', 'Checked GitHub (yapfast/yapfast)'],
  [
    `curl -s https://api.github.com/repos/yapfast/yapfast | python3 -c 'import sys,json; d=json.load(sys.stdin); print(d["license"])'; echo "=== latest release ==="; curl -s https://api.github.com/repos/yapfast/yapfast/releases/latest`,
    'Checked GitHub (yapfast/yapfast)'
  ],
  ['curl -s "https://api.github.com/search/issues?q=repo:yapfast/yapfast+macos&per_page=10" | python3 -c \'import sys,json; print(1)\'', 'Searched GitHub'],
  ['curl -s -i https://api.github.com/repos/yapfast/yapfast/pulls/4 | head -30', 'Checked GitHub (yapfast/yapfast)'],
  ['curl -sL --max-time 20 https://raw.githubusercontent.com/yapfast/yapfast/main/README.md', 'Read the README'],
  ['cd /tmp && curl -sL --max-time 20 https://raw.githubusercontent.com/yapfast/yapfast/main/README.md -o yf_readme.md', 'Read the README'],
  ['wget -q https://raw.githubusercontent.com/yapfast/yapfast/main/Cargo.toml', 'Read Cargo.toml'],
  ['cd /tmp && rm -rf yapfast-probe && git clone --depth 1 https://github.com/yapfast/yapfast yapfast-probe 2>&1 | tail -5; echo "---"; ls /tmp/yapfast-probe 2>/dev/null', 'Downloaded the code (yapfast/yapfast)'],
  ['git clone https://github.com/vercel/next.js.git', 'Downloaded the code (vercel/next.js)'],
  ['cd /tmp/yapfast-probe && head -80 README.md; echo "=== LICENSE ==="; head -5 LICENSE; echo "=== Cargo.toml ==="; cat Cargo.toml', 'Read README.md and 2 more'],
  ['cat Cargo.toml', 'Read Cargo.toml'],
  ['sed -n 1,120p docs/building.md', 'Read building.md'],
  ["sed -n '120,150p' README.md", 'Read README.md'],
  ['head -n 40 src/main.rs', 'Read main.rs'],
  ['tail -f server.log', 'Read server.log'],
  ['cd /tmp/yapfast-probe && ls docs packaging crates ui; echo "=== tree depth ==="; find . -maxdepth 2 -type d -not -path \'./.git*\' | sort | head -40', 'Looked through docs'],
  ['ls -la', 'Looked through the folder'],
  ['find . -name "*.tsx" -not -path "./node_modules/*"', 'Looked through the folder'],
  ['tree -L 2', 'Looked through the folder'],
  ['cd /tmp/yapfast-probe && grep -rn -i "macos\\|mac os\\|apple\\|darwin" --include="*.md" . | grep -v "^./vendor/" | head -60', 'Searched for "macos or mac os or apple or d…"'],
  ['rg -n "useState" src', 'Searched for "useState"'],
  ['rg -n -g "*.ts" TODO', 'Searched for "TODO"'],
  ["grep -rn 'cfg(target_os' src crates", 'Searched for "cfg(target_os"'],
  ['npm test', 'Ran the tests'],
  ['pnpm test -- --run', 'Ran the tests'],
  ['npm run test:unit', 'Ran the tests'],
  ['npx vitest run src/lib', 'Ran the tests'],
  ['python3 -m pytest -q', 'Ran the tests'],
  ['cargo test', 'Ran the tests'],
  ['npm run dev', 'Started the site'],
  ['npm run dev -- -H 0.0.0.0 &', 'Started the site'],
  ['pnpm dev', 'Started the site'],
  ['npm start', 'Started the site'],
  ['python3 -m http.server 8000', 'Started the site'],
  ['npm run build', 'Built the project'],
  ['npm install', 'Installed packages'],
  ['npm i framer-motion', 'Installed framer-motion'],
  ['pnpm add react react-dom', 'Installed react and 1 more'],
  ['npm run lint', 'Checked the code style'],
  ['npx tsc --noEmit', 'Checked the code for errors'],
  ['python3 -c "import json,sys; d=json.load(sys.stdin); print(d[\'name\'])" < data.json', 'Processed the results'],
  ["python3 - <<'EOF'\nimport json\nprint(json.load(open('a.json')))\nEOF", 'Processed the results'],
  ['python3 scripts/make_icons.py', 'Ran make_icons.py'],
  ['node -e "console.log(1+1)"', 'Ran a quick script'],
  ['cat package.json | jq .scripts', 'Read package.json'],
  ['jq ".dependencies" package.json', 'Processed the results'],
  ['rm -rf node_modules', 'Deleted node_modules'],
  ['rm a.txt b.txt c.txt', 'Deleted a.txt and 2 more'],
  ['mv old.css new.css', 'Moved old.css'],
  ['cp -r template/ site/', 'Copied template'],
  ['mkdir -p src/components', 'Made the folder components'],
  ['touch .env.example', 'Made .env.example'],
  ["cat > index.html <<'EOF'\n<html></html>\nEOF", 'Wrote index.html'],
  ['echo "hello" > notes.txt', 'Wrote notes.txt'],
  ['git status', 'Checked what changed'],
  ['git status --short && git diff --stat', 'Checked what changed'],
  ['git remote -v 2>/dev/null; git log --oneline -3 2>/dev/null; ls -la', 'Checked where the code lives'],
  ['git add -A && git commit -m "Save before redesign"', 'Made a git save'],
  ['git commit -am "wip"', 'Made a git save'],
  ['git log --oneline -10', 'Looked at the history'],
  ['git diff HEAD~1 -- src/App.tsx', 'Looked at the changes'],
  ['git checkout -b feature/hero', 'Made a new branch'],
  ['cd /tmp/yapfast-probe && git fetch origin refs/pull/1/head:pr1 2>&1 | tail -2; git log --oneline -5 pr1', 'Got the latest code'],
  ['rustc --version; cargo --version; xcode-select -p 2>&1; sw_vers 2>/dev/null; which nix 2>/dev/null || echo "no nix"', 'Checked the installed tools'],
  ['uname -m; df -h . | tail -1', 'Checked the computer'],
  ['which ffmpeg', 'Checked for ffmpeg'],
  ['lsof -i :3000', "Checked what's running"],
  ['kill -9 1234', 'Stopped a running program'],
  ['brew install ffmpeg', 'Installed ffmpeg'],
  ['pip install requests', 'Installed Python packages'],
  ['open http://localhost:3000', 'Opened the local site'],
  ['curl -s localhost:3000 | head -20', 'Checked the local site'],
  ['curl -X POST https://api.example.com/v1/items -d @body.json', 'Sent a request to api.example.com'],
  ['curl -s https://docs.slint.dev/latest/docs/slint/guide/platforms/desktop/', 'Read docs.slint.dev/…/desktop'],
  ['curl -s https://example.com', 'Read example.com'],
  ['gh repo view yapfast/yapfast', 'Checked GitHub (yapfast/yapfast)'],
  ['gh api repos/yapfast/yapfast/releases', 'Checked GitHub (yapfast/yapfast)'],
  ['ffmpeg -i clip.mov -vf scale=1280:-1 out.mp4', 'Converted clip.mov'],
  ['timeout 20 curl -s https://api.github.com/repos/a/b', 'Checked GitHub (a/b)'],
  ['FOO=1 npm run build', 'Built the project'],
  ['sudo npm install -g vercel', 'Installed vercel'],
  ['vercel --prod', 'Deployed the site'],
  ['tar -xzf release.tar.gz', 'Unpacked release.tar.gz'],
  ['unzip Yapfast-mac.zip -d app', 'Unpacked Yapfast-mac.zip'],
  ['sqlite3 leads.db "select count(*) from leads"', 'Queried the database'],
  ['bash scripts/deploy.sh', 'Ran deploy.sh'],
  ['./build.sh --release', 'Ran build.sh'],
  ['echo "---"', 'Printed a note'],
  ['sleep 2', 'Waited a moment'],
  ['wc -l src/*.ts', 'Counted lines in *.ts'],
  ['xcodebuild -scheme App build', 'Built the project'],
  // Helm's own tools keep their friendly titles.
  ['helm-browser navigate localhost:3000 && helm-browser snapshot', 'Opened localhost:3000 in the browser'],
  ['helm-browser click e3', 'Clicked a button or link in the browser'],
  ['helm-browser page-text', 'Read the whole page in the browser'],
  ['helm-browser page-text 40000', 'Read the whole page in the browser'],
  ['helm-browser batch \'[{"tool":"click","args":{"element":"Search"}}]\'', 'Did several steps in the browser'],
  ['helm-sites start', 'Started the site'],
  ['cd ~/sites/bakery && helm-sites start --phone', 'Started the site for the phone'],
  ['helm-sites start ~/sites/bakery', 'Started the site bakery'],
  ['helm-sites logs', "Read the site's log"],
  ['helm-sites stop --all', 'Stopped every site'],
  ['helm-web fetch https://github.com/yapfast/yapfast', 'Checked GitHub (yapfast/yapfast)'],
  ['helm-web search "yapfast macos build"', 'Searched the web for "yapfast macos build"'],
  ['helm-web fetch https://github.com/yapfast/yapfast & helm-web search "yapfast mac" & wait', 'Checked GitHub (yapfast/yapfast) + 1 more'],
  // Windows (PowerShell / cmd through Git Bash).
  ['Get-ChildItem -Recurse src', 'Looked through the folder'],
  ['Get-Content .\\package.json', 'Read package.json'],
  ['npm.cmd run dev', 'Started the site'],
  ['type C:\\Users\\you\\notes.txt', 'Read notes.txt']
]

describe('commandTitle: real commands become plain English', () => {
  it.each(CASES)('%s', (cmd, title) => {
    expect(commandTitle(cmd)).toBe(title)
  })

  it('never returns the raw command, and stays short', () => {
    for (const [cmd] of CASES) {
      const t = commandTitle(cmd)
      expect(t.length).toBeLessThanOrEqual(52)
      expect(t.startsWith('Ran curl')).toBe(false)
      expect(t).not.toContain(' | ')
      expect(t).not.toContain('&&')
    }
  })

  it('falls back to verb + main target, flagged as not known', () => {
    expect(describeCommand('ffplay song.mp3')).toEqual({ title: 'Ran ffplay on song.mp3', known: false })
    expect(describeCommand('mytool')).toEqual({ title: 'Ran mytool', known: false })
    expect(describeCommand('')).toEqual({ title: 'Ran a command', known: false })
    expect(describeCommand('some-very-long-program-name-here --flag value-with-a-very-long-target-name.txt').title.length).toBeLessThanOrEqual(50)
  })
})

describe('a chain is named by the part that does the work, never by a part that prepares', () => {
  it.each<[string, string]>([
    ['cd ~/work/shop && bash scripts/full-check', 'Ran the full-check script'],
    ['echo "Running all checks" && bash scripts/full-check', 'Ran the full-check script'],
    ['sleep 5 && bash scripts/full-check', 'Ran the full-check script'],
    ['cd ~/work/shop && node scripts/check.mjs --all', 'Ran check.mjs'],
    ['cd ~/work/shop && ./scripts/build', 'Ran the build script'],
    // A heredoc used to hide every line after the first one.
    ["cd ~/work/shop\npython3 - <<'EOF'\nimport time\ntime.sleep(600)\nEOF", 'Ran a quick Python script'],
    ["cd ~/work/shop\ncat > /tmp/run.mjs <<'EOF'\nconsole.log(1)\nEOF\nnode /tmp/run.mjs", 'Ran run.mjs'],
    ["cd ~/work/shop && git commit -m \"$(cat <<'EOF'\nSave it\n\nDon't worry\nEOF\n)\" && git push", 'Made a git save'],
    ["node -e 'x' <<< 'abc'\nnpm test", 'Ran the tests'],
    ["bash <<'EOF'\nnpm test\nEOF", 'Ran the tests'],
    ["zsh -lc 'cd ~/work/shop && npm test'", 'Ran the tests'],
    // Quick looks and small file work give way too.
    ['mkdir -p out && render-all pages', 'Ran render-all on pages'],
    ['rm -rf out; cat notes.md; python3 tools/import.py', 'Ran import.py'],
    ['git status --short && node scripts/check.mjs', 'Ran check.mjs'],
    ['echo yes | ./setup', 'Ran the setup script'],
    ['cat a.json | ./importer', 'Ran the importer script'],
    ['cat a.json | python3 -c "import json"', 'Read a.json'],
    // Shell words are not programs.
    ['for f in a b; do node scripts/check.mjs $f; done', 'Ran check.mjs'],
    ['for ((i=0; i<3; i++)); do node scripts/check.mjs; done', 'Ran check.mjs'],
    ['if [ -f a ]; then node scripts/check.mjs; fi', 'Ran check.mjs'],
    ['while ! curl -s localhost:3000; do sleep 2; done', 'Checked the local site'],
    ['# check every page\n(cd ~/work/shop && node scripts/check.mjs)', 'Ran check.mjs'],
    ['OUT=$(node scripts/check.mjs | tail -5); echo "$OUT"', 'Ran check.mjs'],
    ['STAMP=$(date +%s) node scripts/check.mjs', 'Ran check.mjs'],
    ['nice -n 10 node scripts/check.mjs', 'Ran check.mjs'],
    ['node --import ./hook.mjs scripts/check.mjs', 'Ran check.mjs'],
    // Only preparing parts: the title is right.
    ['cd ~/work/shop', 'Changed folder'],
    ['cd ~/work/shop && echo ready', 'Printed a note'],
    ['echo waiting; sleep 30', 'Waited a moment'],
    ['set -a; source ./shop.env', 'Ran a command']
  ])('%s', (cmd, title) => {
    expect(commandTitle(cmd)).toBe(title)
  })

  it('never shows an argument that could be a secret', () => {
    for (const cmd of [
      'mytool --token abc123secret', 'mytool --token=abc123secret', 'mytool login abc123secret', 'mytool -p abc123secret', 'mytool abc123secret',
      'mytool --api-key abc.secret', 'mytool sk-abc-secret', 'sshpass abcsecret', 'mytool https://me:abc123secret@example.com/hook/abc123secret',
      'mytool "Authorization: Bearer abc123secret"', 'TOKEN=abc123secret mytool', 'export TOKEN=abc123secret'
    ]) {
      expect(commandTitle(cmd)).not.toContain('secret')
      expect(shortCommand(cmd) ?? '').not.toContain('secret')
    }
  })

  it('shortCommand: the program and its first plain argument', () => {
    expect(shortCommand('set -a; source ./shop.env')).toBe('source shop.env')
    expect(shortCommand('cd ~/work/shop && ffplay -v 3 song.mp3')).toBe('ffplay song.mp3')
    expect(shortCommand('')).toBeUndefined()
  })
})

describe('urlTitle', () => {
  it('names GitHub and other pages', () => {
    expect(urlTitle('https://github.com/yapfast/yapfast')).toBe('Checked GitHub (yapfast/yapfast)')
    expect(urlTitle('github.com/yapfast/yapfast/releases')).toBe('Checked the releases (yapfast/yapfast)')
    expect(urlTitle('https://github.com/a/b/blob/main/README.md')).toBe('Read the README')
    expect(urlTitle('https://github.com/a/b/blob/main/src/lib.rs')).toBe('Read lib.rs')
    expect(urlTitle('https://www.example.com/')).toBe('Read example.com')
    expect(urlTitle('http://localhost:5173/', 'open')).toBe('Opened the local site')
    expect(urlTitle('not a url at all')).toBe('Read not a url at all')
  })
})

describe('web tools', () => {
  it('WebFetch / WebSearch / helm-web share the wording', () => {
    expect(webToolTitle('fetch', 'https://github.com/yapfast/yapfast')).toBe('Checked GitHub (yapfast/yapfast)')
    expect(webToolTitle('search', 'is yapfast on mac')).toBe('Searched the web for "is yapfast on mac"')
    expect(webToolTitle('search', undefined)).toBe('Searched the web')
    expect(webCommandTitle('ls')).toBeUndefined()
  })
})

describe('helpers kept from the Pi builder', () => {
  it('browser titles', () => {
    expect(browserCommandTitle('helm-browser press Enter')).toBe('Pressed Enter in the browser')
    expect(browserCommandTitle('ls')).toBeUndefined()
  })

  it('tokenizer keeps quoted words whole and splits operators', () => {
    expect(shellTokens('echo "a b" && ls>out 2>&1')).toEqual([{ word: 'echo' }, { word: 'a b' }, { op: '&&' }, { word: 'ls' }, { op: '>' }, { word: 'out' }, { op: '>' }, { word: '1' }])
  })
})

describe('computer steps (helm-computer / the computer tool)', () => {
  it("plain titles from the input, Codex's wording (no element names)", () => {
    const { computerTitle } = titles
    expect(computerTitle({ action: 'tree', app: 'Safari' })).toBe('Looked at Safari')
    expect(computerTitle({ action: 'apps' })).toBe('Checked the open apps')
    expect(computerTitle({ action: 'shot', app: 'Notes' })).toBe('Took a screenshot of Notes')
    expect(computerTitle({ action: 'shot' })).toBe('Looked at the screen')
    expect(computerTitle({ action: 'act', app: 'Finder', actions: [{ do: 'click', label: 'Save' }] })).toBe('Clicked in Finder')
    expect(computerTitle({ action: 'act', app: 'Notes', actions: [{ do: 'type' }] })).toBe('Typed in Notes')
    expect(computerTitle({ action: 'act', app: 'Notes', actions: [{ do: 'click', label: 'New Note' }, { do: 'type' }] })).toBe('Clicked and typed in Notes')
    expect(computerTitle({ action: 'act', app: 'TextEdit', actions: [{ do: 'click', label: 'Document' }, { do: 'type' }, { do: 'key', keys: 'cmd+s' }] })).toBe('Clicked, typed and pressed ⌘S in TextEdit')
    expect(computerTitle({ action: 'act', app: 'Notes', actions: [{ do: 'click' }, { do: 'type' }, { do: 'key', keys: 'return' }, { do: 'scroll' }] })).toBe('Clicked, typed, pressed ↩ and more in Notes')
    expect(computerTitle({ action: 'act', app: 'Notes', actions: [{ do: 'click', label: 'A' }, { do: 'type' }, { do: 'click', label: 'B' }] })).toBe('Clicked and typed in Notes')
    expect(computerTitle({ action: 'act', app: 'Notes', actions: [{ do: 'key', keys: 'cmd+s' }] })).toBe('Pressed ⌘S in Notes')
    expect(computerTitle({ action: 'act', actions: [{ do: 'open_app', app: 'Notes' }] })).toBe('Opened Notes')
    expect(computerTitle({ action: 'act', app: 'Notes', actions: [{ do: 'open_app', app: 'Notes' }, { do: 'type' }] })).toBe('Opened Notes and typed in Notes')
    expect(computerTitle({ action: 'act', app: 'Finder', actions: [{ do: 'menu', path: ['File', 'New Folder'] }] })).toBe('Chose File > New Folder in Finder')
    expect(computerTitle({ action: 'act', app: 'Notes', actions: [{ do: 'type' }, { do: 'type' }, { do: 'wait' }] })).toBe('Typed in Notes')
  })

  it('a name the model guessed still gets its plain title', () => {
    const { computerTitle } = titles
    expect(computerTitle({ action: 'open', app: 'Notes' })).toBe('Opened Notes')
    expect(computerTitle({ action: 'screenshot', app: 'Notes' })).toBe('Took a screenshot of Notes')
    expect(computerTitle({ action: 'act', app: 'Notes', actions: [{ do: 'activate', app: 'Notes' }, { do: 'hotkey', keys: 'cmd+n' }] })).toBe('Switched to Notes and pressed ⌘N in Notes')
  })

  it('a running step reads in the present tense ("Clicking in App")', () => {
    const live = titles.computerLiveTitle
    expect(live('Clicked in Notes')).toBe('Clicking in Notes')
    expect(live('Looked at Notes')).toBe('Looking at Notes')
    expect(live('Typed in Notes')).toBe('Typing in Notes')
    expect(live('Opened TextEdit')).toBe('Opening TextEdit')
    expect(live('Pressed ⌘S in TextEdit')).toBe('Pressing ⌘S in TextEdit')
    expect(live('Clicked, typed and pressed ⌘S in TextEdit')).toBe('Clicking, typing and pressing ⌘S in TextEdit')
    expect(live('Opened Notes and typed in Notes')).toBe('Opening Notes and typing in Notes')
    expect(live('Took a screenshot of Notes')).toBe('Taking a screenshot of Notes')
    expect(live('Checked the open apps')).toBe('Checking the open apps')
    expect(live('Double-clicked in Finder')).toBe('Double-clicking in Finder')
    expect(live('Chose File > Save and Close in Pages')).toBe('Choosing File > Save and Close in Pages')
  })

  it("Pi's helm-computer commands", () => {
    expect(commandTitle('helm-computer tree Notes')).toBe('Looked at Notes')
    expect(commandTitle(`helm-computer act '{"app":"Finder","actions":[{"do":"click","id":"e3"}]}'`)).toBe('Clicked in Finder')
    expect(commandTitle('helm-computer apps')).toBe('Checked the open apps')
    expect(commandTitle('helm-computer shot "Google Chrome"')).toBe('Took a screenshot of Google Chrome')
    expect(titles.computerCommandInput('ls -la')).toBeUndefined()
  })

  it('the result line that becomes the finished title', () => {
    expect(titles.computerResultTitle('Clicked in Finder\nDone: 1 of 1 step.')).toBe('Clicked in Finder')
    expect(titles.computerResultTitle('Tinihero never types into password fields, even when asked.')).toBeUndefined()
  })
})

describe('a dot messaging another dot: one quiet line', async () => {
  const { browserCommandTitle, dotMessageTitle } = await import('./step-titles')
  it('Claude and Pi say the same', () => {
    expect(dotMessageTitle('dot_message', { to: 'Ceo', text: 'hi' })).toBe('Messaged Ceo')
    expect(dotMessageTitle('dot_group', { members: ['Ceo', 'Harbor'] })).toBe('Messaged the group with Ceo, Harbor')
    expect(browserCommandTitle(`helm-browser dot-message '{"to":"Ceo","text":"hi"}'`)).toBe('Messaged Ceo')
    expect(browserCommandTitle('helm-browser dot-group \'{"members":["Ceo"],"name":"Launch"}\'')).toBe('Messaged the group Launch')
  })
})

describe('a dot setting up dots and groups: plain lines', async () => {
  const { browserCommandTitle, dotTeamTitle } = await import('./step-titles')
  it('Claude and Pi say the same', () => {
    expect(dotTeamTitle('dot_create', { name: 'Lead Finder' })).toBe('Created Lead Finder')
    expect(dotTeamTitle('dot_group_add', { dot: 'Writer', group: 'Cold email team' })).toBe('Added Writer to Cold email team')
    expect(browserCommandTitle(`helm-browser dot-create '{"name":"Lead Finder","instructions":"x"}'`)).toBe('Created Lead Finder')
    expect(browserCommandTitle(`helm-browser dot-group-create '{"name":"Cold email team","members":["A"]}'`)).toBe('Made the group Cold email team')
  })
})
