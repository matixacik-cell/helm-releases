/**
 * FakeEngine: a pretend brain that replays a realistic scripted conversation
 * (streamed text + several tool calls + usage + session id). No processes, no
 * network, no cost. Used by tests, by `npm run shots`, and by the UI builder
 * (run the app with HELM_FAKE_ENGINE=1).
 *
 * Pure TypeScript with no Node or DOM imports, so it also runs in the renderer.
 */
import {
  ChatBusyError,
  type BrainId,
  type EmitEvent,
  type Engine,
  type EngineChat,
  type EngineEvent,
  type EngineHealth,
  type OneShotRequest,
  type StartChatOptions,
  type TodoItem,
  type ToolKind,
  type UserMessage
} from './engine'
import { TEMPLATES, validateProposal, type AutomationProposal } from './automations'
import { validateInstructionsProposal, type InstructionsProposal } from './instructions'
import { GOAL_TAG } from './goal'
import { codeFromEdits, codeFromPatch, codeFromWrite } from './step-code'

/** One step of a scripted assistant turn. */
export type FakeStep =
  | { do: 'text'; text: string }
  | { do: 'message-done' }
  /** `ms`: how long it runs (default 2 x stepMs); screenshots keep a step running with a long one. */
  | { do: 'tool'; kind: ToolKind; title: string; detail?: string; ok?: boolean; summary?: string; ms?: number; tool?: string; code?: FakeCode }
  /** The brain's plan (task monitor checklist). */
  | { do: 'todos'; mode: 'replace' | 'merge'; items: TodoItem[] }
  | { do: 'usage'; usedTokens: number; turnOutputTokens?: number }
  | { do: 'error'; message: string; fatal?: boolean }
  | { do: 'pause'; ms: number }
  /**
   * A tool that needs approval when the chat is on "Ask for approval": emits
   * `approval-request`, waits for respond(), then runs (allowed) or fails (denied).
   * On "Bypass permissions" it just runs like a plain tool step.
   */
  | { do: 'approval-tool'; kind: ToolKind; title: string; detail?: string; summary?: string }
  /** propose_automation: the proposal card (checked like the real tool). */
  | { do: 'automation'; proposal: AutomationProposal }
  | { do: 'instructions'; proposal: InstructionsProposal }
  /** A picture the AI made (Codex image generation): `generated-image` with the file `picture()` wrote. */
  | { do: 'picture' }
  /** A browser command through `browser()` (the dots computer's tests: "FAKE BROWSER: [...]"). */
  | { do: 'browser'; command: string; args: Record<string, unknown> }
  /** Says what the browser steps returned ("Done. <the last page's first line>"). */
  | { do: 'browser-report' }

/** A scripted edit or write: goes through the same builders as a real brain's. */
export type FakeCode = { write: string; path: string; isNew?: boolean } | { path: string; old: string; next: string; patch: { oldStart: number; newStart: number; lines: string[] }[] }

/** What a plan-mode turn answers (FakeEngine, screenshots). */
export const FAKE_PLAN = `# Add a dark mode toggle

## Goal
A sun/moon button in the header that switches the whole site between light and dark, and remembers the choice.

## Files
- \`src/components/Header.tsx\` (add the button)
- \`src/components/ThemeToggle.tsx\` (new: the button itself)
- \`src/styles/globals.css\` (dark colours)

## Steps
1. Make the ThemeToggle button with a sun and a moon icon.
2. Put it at the top right of the header.
3. Add the dark colours and switch them with one class on the page.
4. Remember the choice in the browser for next time.

## Risks
- Some images and logos may look wrong on a dark background.

## How we'll check it
Open the site in the browser panel, click the button, and check every page in both modes.`

/** What a fake turn proposes when asked for an automation (FakeEngine, e2e, screenshots). */
export const FAKE_PROPOSAL: AutomationProposal = { name: 'Morning site check', prompt: TEMPLATES[0]!.prompt, schedule: { kind: 'weekdays', time: '8:00' } }

/** A message asking for an automation (the composer's sentence, or naming the tool). */
export const wantsAutomation = (text: string): boolean => /propose_automation|\ban automation that runs\b/i.test(text)

/** What the fake brain suggests for "Help me set up my instructions" (a card with marked changes). */
export const FAKE_INSTRUCTIONS: InstructionsProposal = {
  sections: {
    about: '- Runs a small web agency for local businesses.\n- Usual stack: Next.js, Tailwind, Supabase.',
    talk: '- Plain English, short. Define a technical word the first time.\n- One step at a time.',
    safety: '- Never deploy, push or send anything without a yes.'
  }
}

/** A message asking to set up instructions (the composer's starter, or naming the tool). */
export const wantsInstructions = (text: string): boolean => /propose_instructions|\bset up my instructions\b/i.test(text)

const INSTRUCTIONS_SCRIPT: readonly FakeStep[] = [
  { do: 'text', text: 'Here is a short version you can check. ' },
  { do: 'message-done' },
  { do: 'instructions', proposal: FAKE_INSTRUCTIONS },
  { do: 'text', text: 'Changed lines are marked. Click Save instructions to use them for new tasks.' },
  { do: 'message-done' }
]

const AUTOMATION_SCRIPT: readonly FakeStep[] = [
  { do: 'text', text: 'Here is an automation for that. ' },
  { do: 'message-done' },
  { do: 'automation', proposal: FAKE_PROPOSAL },
  { do: 'text', text: 'It checks your sites every weekday at 8:00 and only reports. Click Create automation to turn it on.' },
  { do: 'message-done' }
]

/** "... take your time ...": a slow turn (~10 s of steps), so a test can see it working. */
export const wantsSlow = (text: string): boolean => /\btake your time\b/i.test(text)
/** "... stream a long answer ...": a long streamed reply (the split view test runs several at once). */
export const wantsLongStream = (text: string): boolean => /\bstream a long answer\b/i.test(text)
/** "... draw a picture ...": an image generation turn (a generated picture, then a line about it). */
export const wantsPicture = (text: string): boolean => /\bdraw a picture\b/i.test(text)

const PICTURE_SCRIPT: readonly FakeStep[] = [{ do: 'picture' }, { do: 'text', text: 'Here is the boat at sunset, in a flat poster style.' }, { do: 'message-done' }]

const LONG_STREAM_SCRIPT: readonly FakeStep[] = [
  { do: 'text', text: Array.from({ length: 80 }, (_, i) => `Line ${i + 1} of a long answer, streamed a few letters at a time so the screen has real work to do.`).join('\n\n') },
  { do: 'message-done' }
]
/** "... show live activity ...": narration, reads, real-looking code cards, a secret file (e2e:live-activity, shots). */
export const wantsLiveActivity = (text: string): boolean => /\bshow live activity\b/i.test(text)
/** "... keep it running ...": the same turn, ending in a command that runs for a long time (screenshots). */
const wantsHold = (text: string): boolean => /\bkeep it running\b/i.test(text)

const HEADER_PATCH = {
  path: 'src/components/Header.tsx',
  old: '        <nav>{links}</nav>\n        <Logo />',
  next: '        <nav>{links}</nav>\n        <ThemeToggle />\n        <Logo size="small" />',
  patch: [
    {
      oldStart: 41,
      newStart: 41,
      lines: [
        '       <div className="header-row">',
        '         <nav>{links}</nav>',
        '-        <Logo />',
        '+        <ThemeToggle />',
        '+        <Logo size="small" />',
        '       </div>',
        '     </header>'
      ]
    }
  ]
}
const TOGGLE = Array.from({ length: 31 }, (_, i) =>
  i === 0
    ? "import { useTheme } from './useTheme'"
    : i === 2
      ? 'export function ThemeToggle() {'
      : i === 3
        ? '  const { dark, flip } = useTheme()'
        : i === 30
          ? '}'
          : `  // line ${i + 1} of the new toggle`
).join('\n')
const CSS_PATCH = {
  path: 'src/styles/globals.css',
  old: ':root { --bg: #fff; }',
  next: ':root { --bg: #fff; }\n.dark { --bg: #111; }',
  patch: [{ oldStart: 12, newStart: 12, lines: [' :root { --bg: #fff; }', '+.dark { --bg: #111; }', ' body { background: var(--bg); }'] }]
}

export function liveActivityScript(hold: boolean): readonly FakeStep[] {
  const ms = 700
  return [
    { do: 'pause', ms: 1400 },
    { do: 'text', text: 'Now reading how the header is built, so the toggle fits in.' },
    { do: 'message-done' },
    { do: 'tool', kind: 'read', title: 'Read SKILL.md', detail: '/Applications/Helm.app/Contents/Resources/skills/taste/SKILL.md', summary: '214 lines', tool: 'Read', ms: 1600 },
    { do: 'tool', kind: 'read', title: 'Read package.json', detail: 'package.json', summary: '38 lines', tool: 'Read', ms },
    { do: 'tool', kind: 'read', title: 'Read Header.tsx', detail: 'src/components/Header.tsx', summary: '112 lines', tool: 'Read', ms },
    { do: 'tool', kind: 'search', title: 'Searched for "theme"', detail: 'rg -n "theme" src', summary: '6 matches in 3 files', tool: 'Grep', ms },
    { do: 'tool', kind: 'bash', title: 'Checked the git status', detail: 'git status --short', summary: 'clean', tool: 'Bash', ms },
    { do: 'usage', usedTokens: 9_800, turnOutputTokens: 1_240 },
    { do: 'text', text: 'Now adding the button to the header.' },
    { do: 'message-done' },
    { do: 'tool', kind: 'edit', title: 'Edited Header.tsx', detail: HEADER_PATCH.path, summary: '+2 -1', tool: 'Edit', ms: 900, code: HEADER_PATCH },
    {
      do: 'tool',
      kind: 'write',
      title: 'Wrote ThemeToggle.tsx',
      detail: 'src/components/ThemeToggle.tsx',
      summary: 'Created',
      tool: 'Write',
      ms: 900,
      code: { path: 'src/components/ThemeToggle.tsx', write: TOGGLE, isNew: true }
    },
    {
      do: 'tool',
      kind: 'write',
      title: 'Wrote .env.local',
      detail: '.env.local',
      summary: 'Created',
      tool: 'Write',
      ms: 500,
      code: { path: '.env.local', write: 'SECRET_THEME_KEY=abc123\nOTHER=2', isNew: true }
    },
    { do: 'tool', kind: 'edit', title: 'Edited globals.css', detail: CSS_PATCH.path, summary: '+1 -0', tool: 'Edit', ms: 900, code: CSS_PATCH },
    { do: 'usage', usedTokens: 12_300, turnOutputTokens: 3_612 },
    { do: 'text', text: 'Now running the tests to be sure nothing broke.' },
    { do: 'message-done' },
    { do: 'tool', kind: 'bash', title: 'Ran the tests', detail: 'npm test -- --reporter=dot src/components', summary: '12 passed', tool: 'Bash', ms: hold ? 600_000 : 2600 },
    { do: 'text', text: 'Done. The sun and moon button now sits at the top right of the header.' },
    { do: 'message-done' }
  ]
}

/** "... ask before you run ...": a turn whose test run needs his OK on "Ask for approval". */
export const wantsApproval = (text: string): boolean => /\bask before you run\b/i.test(text)

const SLOW_SCRIPT: readonly FakeStep[] = [
  { do: 'text', text: 'On it. I will look around first.' },
  { do: 'message-done' },
  { do: 'tool', kind: 'read', title: 'Read package.json', detail: 'package.json', summary: '38 lines', tool: 'Read', ms: 3500 },
  { do: 'tool', kind: 'search', title: 'Searched for "theme"', detail: 'rg -n "theme" src', summary: '6 matches in 3 files', ms: 3500 },
  { do: 'tool', kind: 'read', title: 'Read Header.tsx', detail: 'src/components/Header.tsx', summary: '112 lines', tool: 'Read', ms: 3500 },
  { do: 'text', text: 'Done looking. The header is the right place for it.' },
  { do: 'message-done' }
]

const APPROVAL_SCRIPT: readonly FakeStep[] = [
  { do: 'text', text: 'I will run the tests first.' },
  { do: 'message-done' },
  { do: 'tool', kind: 'read', title: 'Read package.json', detail: 'package.json', summary: '38 lines', tool: 'Read' },
  { do: 'approval-tool', kind: 'bash', title: 'Run the tests', detail: 'npm test', summary: '12 passed' },
  { do: 'text', text: 'All 12 tests pass.' },
  { do: 'message-done' }
]

/** The default scripted turn: a small "add a dark mode toggle" job with 5 tool calls. */
export const DEFAULT_FAKE_SCRIPT: readonly FakeStep[] = [
  { do: 'usage', usedTokens: 4_100 },
  { do: 'text', text: "Sure. I'll look at how the site is built first, " },
  { do: 'text', text: 'so the toggle matches what is already there.' },
  { do: 'message-done' },
  {
    do: 'todos',
    mode: 'replace',
    items: [
      { id: '1', text: 'Look at how the site is built', status: 'in_progress' },
      { id: '2', text: 'Add the sun/moon button to the header', status: 'pending' },
      { id: '3', text: 'Run the tests', status: 'pending' }
    ]
  },
  { do: 'tool', kind: 'read', title: 'Read package.json', detail: 'package.json', summary: '38 lines', tool: 'Read' },
  {
    do: 'tool',
    kind: 'search',
    title: 'Searched for "theme"',
    detail: 'rg -n "theme" src',
    summary: '6 matches in 3 files'
  },
  { do: 'tool', kind: 'read', title: 'Read Header.tsx', detail: 'src/components/Header.tsx', summary: '112 lines', tool: 'Read' },
  {
    do: 'todos',
    mode: 'merge',
    items: [
      { id: '1', status: 'done' },
      { id: '2', status: 'in_progress' }
    ]
  },
  { do: 'usage', usedTokens: 9_800 },
  { do: 'text', text: 'Found it. The header already has a spot for buttons, ' },
  { do: 'text', text: 'so I added a small sun/moon switch there.' },
  { do: 'message-done' },
  {
    do: 'tool',
    kind: 'edit',
    title: 'Edited Header.tsx',
    detail: 'src/components/Header.tsx',
    summary: '+14 -2'
  },
  {
    do: 'tool',
    kind: 'write',
    title: 'Created ThemeToggle.tsx',
    detail: 'src/components/ThemeToggle.tsx',
    summary: '41 lines'
  },
  {
    do: 'todos',
    mode: 'merge',
    items: [
      { id: '2', status: 'done' },
      { id: '3', status: 'in_progress' }
    ]
  },
  { do: 'tool', kind: 'bash', title: 'Ran npm test', detail: 'npm test', summary: '12 passed', tool: 'Bash' },
  { do: 'todos', mode: 'merge', items: [{ id: '3', status: 'done' }] },
  { do: 'usage', usedTokens: 12_300 },
  { do: 'text', text: 'Done. **What changed:** a sun/moon button now sits in the top-right of the header.\n\n' },
  { do: 'text', text: 'Click it and the whole site switches between light and dark. ' },
  { do: 'text', text: 'It remembers your choice next time you open the page.' },
  { do: 'message-done' }
]

/**
 * How the fake brain plays a goal (tests, shots), read from the goal's words:
 * "finish at turn 3", "never finish", "loop forever", "no verdict"; "slowly" = slow turns;
 * "ask before you run" = every turn asks first. A goal with none of them finishes at turn 2.
 */
export interface FakeGoalMode {
  kind: 'finish' | 'never' | 'loop' | 'silent'
  at: number
  slow: boolean
  ask: boolean
}

export function fakeGoalMode(text: string): FakeGoalMode | null {
  const finish = /\bfinish at turn (\d+)\b/i.exec(text)
  const never = /\bnever finish\b/i.test(text)
  const loop = /\bloop forever\b/i.test(text)
  const silent = /\bno verdict\b/i.test(text)
  if (!finish && !never && !loop && !silent) return null
  return { kind: finish ? 'finish' : never ? 'never' : loop ? 'loop' : 'silent', at: finish ? Number(finish[1]) : 2, slow: /\bslowly\b/i.test(text), ask: wantsApproval(text) }
}

const FAKE_GOAL_SAYS: readonly [string, string][] = [
  ['Read the pages and made a list of what is missing.', 'Build the header.'],
  ['Built the header and wired the links up.', 'Write the pricing section.'],
  ['Wrote the pricing section with the three real plans.', 'Add the contact form.'],
  ['Added the contact form and its validation.', 'Check the mobile layout.'],
  ['Fixed the mobile layout on small phones.', 'Compress the images.'],
  ['Compressed the images so the first paint is faster.', 'Run the link checker.'],
  ['Ran the link checker and repaired two dead links.', 'Tidy the footer.']
]

const verdictBlock = (status: string, why: string, next: string) => `\n\n<${GOAL_TAG}>\nstatus: ${status}\nwhy: ${why}\nnext: ${next}\n</${GOAL_TAG}>`

/** One scripted goal turn. */
export function fakeGoalScript(mode: FakeGoalMode, turn: number): readonly FakeStep[] {
  const [why, next] = FAKE_GOAL_SAYS[(turn - 1) % FAKE_GOAL_SAYS.length]!
  const ms = mode.slow ? 1800 : undefined
  const work: FakeStep[] = [
    ...(mode.ask ? [{ do: 'approval-tool', kind: 'bash', title: 'Run the build', detail: 'npm run build', summary: 'Built' } as const] : []),
    { do: 'tool', kind: 'edit', title: `Edited page-${turn}.tsx`, detail: `src/page-${turn}.tsx`, summary: '+12 -3', ...(ms ? { ms } : {}) }
  ]
  const done = mode.kind === 'finish' && turn >= mode.at
  const say = (text: string): FakeStep[] => [{ do: 'text', text }, { do: 'message-done' }]
  if (done) return [...work, ...say(`All of it is finished and checked.${verdictBlock('done', 'Every page is built and the checks pass.', 'nothing')}`)]
  if (mode.kind === 'loop') return [...say(`I tried the same check again and it still fails.${verdictBlock('not done', 'The check still fails.', 'Try the check again.')}`)]
  if (mode.kind === 'silent') return [...work, ...say(`${why} Moving on.`)]
  return [...work, ...say(`${why}${verdictBlock('not done', why, next)}`)]
}

export interface FakeEngineOptions {
  brain?: BrainId
  /** Delay between steps in ms. 0 = as fast as possible (tests). Default 40. */
  stepMs?: number
  /** Split text steps into chunks of this many characters to imitate streaming. Default 6. */
  chunkChars?: number
  /** Script for every turn. Default: DEFAULT_FAKE_SCRIPT. */
  script?: readonly FakeStep[]
  /** false = health() reports offline (to show the offline dot). Default true. */
  healthy?: boolean
  /** Context window size for usage events. Default 200k. */
  limitTokens?: number
  /** Writes a picture file for a `picture` step and returns its path (main only; none = the step is skipped). */
  picture?: (chatId: string) => Promise<string | null>
  /** Runs a `browser` step (the dot runner's tests drive a dot's own computer with it). */
  browser?: (chatId: string, command: string, args: Record<string, unknown>) => Promise<unknown>
}

/**
 * "FAKE BROWSER: [{"command":"navigate","args":{"url":"..."}}, ...]" at the end of a message: those
 * browser commands in order (`needs_you` {what} hands the computer to the user and waits), then a
 * short report.
 */
export function fakeBrowserScript(text: string): FakeStep[] | null {
  const m = /FAKE BROWSER:\s*(\[[\s\S]*\])\s*$/.exec(text)
  if (!m) return null
  try {
    const list = JSON.parse(m[1]!) as { command: string; args?: Record<string, unknown> }[]
    return [...list.map((c): FakeStep => ({ do: 'browser', command: String(c.command), args: c.args ?? {} })), { do: 'browser-report' }]
  } catch {
    return null
  }
}

/** One line of what a browser step returned (a snapshot's page text, a hand-off's answer, an error). */
function browserLine(result: unknown): string {
  const r = (result ?? {}) as { formatted?: string; say?: string; text?: string; url?: string; title?: string }
  if (typeof r.text === 'string' && r.text) return r.text.replace(/\s+/g, ' ').slice(0, 160)
  if (typeof r.say === 'string') return r.say
  if (typeof r.title === 'string' || typeof r.url === 'string') return `${r.title ?? ''} ${r.url ?? ''}`.trim()
  return JSON.stringify(result ?? null).slice(0, 160)
}

const sleep = (ms: number) => new Promise<void>((resolve) => (ms > 0 ? setTimeout(resolve, ms) : queueMicrotask(resolve)))

let counter = 0
const nextId = (prefix: string) => `${prefix}_${(++counter).toString(36)}_${Date.now().toString(36)}`

export class FakeEngine implements Engine {
  readonly brain: BrainId
  private readonly opts: Required<Omit<FakeEngineOptions, 'brain'>>

  constructor(options: FakeEngineOptions = {}) {
    this.brain = options.brain ?? 'claude'
    this.opts = {
      stepMs: options.stepMs ?? 40,
      chunkChars: options.chunkChars ?? 6,
      script: options.script ?? DEFAULT_FAKE_SCRIPT,
      healthy: options.healthy ?? true,
      limitTokens: options.limitTokens ?? 200_000,
      picture: options.picture ?? (async () => null),
      browser:
        options.browser ??
        (async () => {
          throw new Error('No browser here.')
        })
    }
  }

  async health(): Promise<EngineHealth> {
    return this.opts.healthy ? { ok: true, checkedAt: Date.now() } : { ok: false, detail: 'Fake brain is set to offline', checkedAt: Date.now() }
  }

  async startChat(opts: StartChatOptions, emit: EmitEvent): Promise<EngineChat> {
    return new FakeChat(opts, emit, this.opts)
  }

  /** Canned answers for the task monitor and chat titles. */
  async oneShot(req: OneShotRequest): Promise<string> {
    await sleep(this.opts.stepMs)
    if (req.purpose === 'title') return req.prompt.includes('\nCurrent title: ') ? 'KEEP' : 'Sample Chat Title'
    const task = /^Task: (.*)$/m.exec(req.prompt)?.[1] ?? 'this task'
    return `You asked: ${task}. The fake brain finished the last step. Next: check the result and ask for changes.`
  }
}

class FakeChat implements EngineChat {
  readonly chatId: string
  sessionId: string | undefined
  private running = false
  private cancelled = false
  private disposed = false
  private announcedSession = false
  private turnCount = 0
  private readonly pending = new Map<string, (allow: boolean) => void>()
  /** Steered messages not read yet: read at the next step, like a real brain after its tool calls. */
  private steers: string[] = []
  /** The goal this chat is playing (fakeGoalMode), and its turn count. */
  private goal: { mode: FakeGoalMode; turn: number } | null = null

  constructor(
    private readonly start: StartChatOptions,
    private readonly emit: EmitEvent,
    private readonly opts: Required<Omit<FakeEngineOptions, 'brain'>>
  ) {
    this.chatId = start.chatId
    this.sessionId = start.resumeSessionId
  }

  async send(message: UserMessage): Promise<void> {
    if (this.disposed) throw new Error(`Chat ${this.chatId} was disposed`)
    if (this.running) throw new ChatBusyError(this.chatId)
    this.running = true
    this.cancelled = false
    const chatId = this.chatId
    try {
      if (!this.announcedSession) {
        this.sessionId ??= nextId('fake_session')
        this.announcedSession = true
        this.emit({ type: 'session', chatId, sessionId: this.sessionId })
      }
      let messageId = nextId('msg')
      let messageText = ''
      const turn = ++this.turnCount
      if (message.text.includes(`<${GOAL_TAG}>`)) {
        const told = fakeGoalMode(message.text)
        if (told) this.goal = { mode: told, turn: 0 }
        this.goal ??= { mode: { kind: 'finish', at: 2, slow: false, ask: false }, turn: 0 }
      }
      const goalScript = this.goal && message.text.includes(`<${GOAL_TAG}>`) && !message.plan ? fakeGoalScript(this.goal.mode, ++this.goal.turn) : null
      const browserScript = fakeBrowserScript(message.text)
      let browserSaid = ''
      const script: readonly FakeStep[] = browserScript
        ? browserScript
        : goalScript
        ? goalScript
        : message.plan
          ? [
              { do: 'tool', kind: 'read', title: 'Read Header.tsx', detail: 'src/components/Header.tsx', summary: '112 lines' },
              { do: 'tool', kind: 'search', title: 'Searched for "theme"', detail: 'rg -n "theme" src', summary: '6 matches in 3 files' }
            ]
          : wantsLiveActivity(message.text)
            ? liveActivityScript(wantsHold(message.text))
            : wantsApproval(message.text)
              ? APPROVAL_SCRIPT
              : wantsLongStream(message.text)
                ? LONG_STREAM_SCRIPT
                : wantsPicture(message.text)
                  ? PICTURE_SCRIPT
                  : wantsSlow(message.text)
                    ? SLOW_SCRIPT
                    : wantsInstructions(message.text)
                      ? INSTRUCTIONS_SCRIPT
                      : wantsAutomation(message.text)
                        ? AUTOMATION_SCRIPT
                        : this.opts.script
      for (const step of script) {
        if (this.cancelled) break
        await sleep(this.opts.stepMs)
        if (this.cancelled) break
        for (const steerId of this.steers.splice(0)) this.emit({ type: 'steered', chatId, steerId })
        switch (step.do) {
          case 'text': {
            for (let i = 0; i < step.text.length; i += this.opts.chunkChars) {
              if (this.cancelled) break
              const text = step.text.slice(i, i + this.opts.chunkChars)
              messageText += text
              this.emit({ type: 'text-delta', chatId, messageId, text })
              if (this.opts.stepMs > 0) await sleep(Math.ceil(this.opts.stepMs / 4))
            }
            break
          }
          case 'automation':
            this.emit({ type: 'automation-proposal', chatId, id: nextId('tool'), proposal: validateProposal(step.proposal) })
            break
          case 'instructions':
            this.emit({ type: 'instructions-proposal', chatId, id: nextId('tool'), proposal: validateInstructionsProposal(step.proposal) })
            break
          case 'picture': {
            const path = await this.opts.picture(chatId).catch(() => null)
            if (path) this.emit({ type: 'generated-image', chatId, id: nextId('img'), path })
            break
          }
          case 'browser': {
            const id = nextId('tool')
            const handOff = step.command === 'needs_you'
            const title = handOff ? `Handed the browser over: ${String(step.args.what ?? '')}` : `Browser ${step.command}`
            this.emit({ type: 'tool-start', chatId, id, kind: 'other', title, tool: 'browser' })
            let ok = true
            try {
              browserSaid = browserLine(await this.opts.browser(chatId, step.command, step.args))
            } catch (e) {
              ok = false
              browserSaid = e instanceof Error ? e.message : String(e)
            }
            this.emit({ type: 'tool-end', chatId, id, ok, summary: browserSaid.slice(0, 120) })
            break
          }
          case 'browser-report': {
            const text = `Done. ${browserSaid}`
            messageText += text
            this.emit({ type: 'text-delta', chatId, messageId, text })
            break
          }
          case 'message-done':
            this.emit({ type: 'message-done', chatId, messageId, text: messageText })
            messageId = nextId('msg')
            messageText = ''
            break
          case 'tool': {
            const id = nextId('tool')
            this.emit({
              type: 'tool-start',
              chatId,
              id,
              kind: step.kind,
              title: step.title,
              ...(step.detail !== undefined ? { detail: step.detail } : {}),
              ...(step.tool !== undefined ? { tool: step.tool } : {}),
              ...(step.code
                ? { code: 'write' in step.code ? codeFromWrite(step.code.path, step.code.write) : codeFromEdits(step.code.path, [{ oldText: step.code.old, newText: step.code.next }]) }
                : {})
            })
            await this.waitOrStop(step.ms ?? this.opts.stepMs * 2)
            {
              const done = step.code ? ('write' in step.code ? codeFromWrite(step.code.path, step.code.write, step.code.isNew) : codeFromPatch(step.code.path, step.code.patch)) : undefined
              this.emit({
                type: 'tool-end',
                chatId,
                id,
                ok: step.ok ?? true,
                ...(step.summary !== undefined ? { summary: step.summary } : {}),
                ...(done ? { code: done } : {})
              })
            }
            break
          }
          case 'usage':
            this.emit({
              type: 'usage',
              chatId,
              usedTokens: step.usedTokens,
              limitTokens: this.opts.limitTokens,
              ...(step.turnOutputTokens !== undefined ? { turnOutputTokens: step.turnOutputTokens } : {})
            })
            break
          case 'error':
            this.emit({
              type: 'error',
              chatId,
              message: step.message,
              ...(step.fatal !== undefined ? { fatal: step.fatal } : {})
            })
            break
          case 'pause':
            await sleep(step.ms)
            break
          case 'todos':
            this.emit({ type: 'todos', chatId, mode: step.mode, items: step.items })
            break
          case 'approval-tool': {
            const id = nextId('tool')
            const detail = step.detail !== undefined ? { detail: step.detail } : {}
            this.emit({ type: 'tool-start', chatId, id, kind: step.kind, title: step.title, ...detail })
            let allowed = true
            if (this.start.access === 'ask') {
              const requestId = nextId('approval')
              const answer = new Promise<boolean>((resolve) => this.pending.set(requestId, resolve))
              this.emit({ type: 'approval-request', chatId, requestId, kind: step.kind, title: step.title, toolId: id, ...detail })
              allowed = await answer
            }
            if (allowed) await sleep(this.opts.stepMs * 2)
            this.emit({
              type: 'tool-end',
              chatId,
              id,
              ok: allowed && !this.cancelled,
              ...(allowed ? (step.summary !== undefined ? { summary: step.summary } : {}) : { summary: 'Not allowed' })
            })
            break
          }
        }
      }
      if (!this.cancelled) for (const steerId of this.steers.splice(0)) this.emit({ type: 'steered', chatId, steerId })
      if (message.plan && !this.cancelled) this.emit({ type: 'plan', chatId, text: FAKE_PLAN })
      this.emit({ type: 'turn-mark', chatId, mark: { after: `${this.sessionId}:a${turn}`, before: `${this.sessionId}:u${turn}` } })
      this.emit({ type: 'turn-done', chatId, reason: this.cancelled ? 'cancelled' : 'complete' })
    } finally {
      this.running = false
    }
  }

  /** Pretend /compact: the context shrinks to a sixth. */
  async compact(): Promise<void> {
    if (this.disposed) throw new Error(`Chat ${this.chatId} was disposed`)
    if (this.running) throw new ChatBusyError(this.chatId)
    this.running = true
    const chatId = this.chatId
    try {
      await sleep(this.opts.stepMs)
      if (!this.announcedSession) {
        this.emit({ type: 'error', chatId, message: 'Nothing to compress yet: this chat has no conversation.' })
      } else {
        this.emit({ type: 'compacted', chatId, tokensBefore: 12_300, tokensAfter: 2_050 })
        this.emit({ type: 'usage', chatId, usedTokens: 2_050, limitTokens: this.opts.limitTokens })
      }
      this.emit({ type: 'turn-done', chatId, reason: 'complete' })
    } finally {
      this.running = false
    }
  }

  /** A long pretend tool ends the moment it is stopped, like a real one. */
  private async waitOrStop(ms: number): Promise<void> {
    const end = Date.now() + ms
    while (!this.cancelled && Date.now() < end) await sleep(Math.min(50, end - Date.now()))
  }

  async steer(_message: UserMessage, steerId: string): Promise<boolean> {
    if (!this.running || this.cancelled || this.disposed) return false
    this.steers.push(steerId)
    return true
  }

  async respond(requestId: string, allow: boolean): Promise<void> {
    const resolve = this.pending.get(requestId)
    if (!resolve) return
    this.pending.delete(requestId)
    this.emit({ type: 'approval-done', chatId: this.chatId, requestId, allowed: allow })
    resolve(allow)
  }

  async denyPending(_reason: string): Promise<number> {
    const ids = [...this.pending.keys()]
    for (const id of ids) await this.respond(id, false)
    return ids.length
  }

  private denyAllPending(): void {
    for (const id of [...this.pending.keys()]) void this.respond(id, false)
  }

  async cancel(): Promise<void> {
    if (this.running) this.cancelled = true
    this.denyAllPending()
  }

  async dispose(): Promise<void> {
    this.cancelled = true
    this.disposed = true
    this.denyAllPending()
  }
}

/** Convenience for tests: run one turn and collect every event. */
export async function collectTurn(engine: Engine, opts: StartChatOptions, message: UserMessage): Promise<EngineEvent[]> {
  const events: EngineEvent[] = []
  const chat = await engine.startChat(opts, (e) => events.push(e))
  await chat.send(message)
  await chat.dispose()
  return events
}
