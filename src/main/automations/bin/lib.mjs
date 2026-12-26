// @ts-check
/**
 * propose_automation: the AI suggests a scheduled automation; Helm shows it as a
 * card and the user decides (Create automation / Edit first). This tool creates
 * nothing: it checks the arguments with Helm's own schedule parser
 * (shared.gen.mjs = src/shared/automations.ts) and answers with plain words plus
 * a marker line the engines' mappers turn into the card.
 */
import { proposalReply, validateProposal } from './shared.gen.mjs'
import { instructionsReply, validateInstructionsProposal } from './instructions.gen.mjs'
import { scheduleProblem, normalizeSchedule, parseTime } from './shared.gen.mjs'
import { setupReply, validateSetupProposal } from './dots.gen.mjs'
import { DOT_NAME } from '../../browser/bin/names.mjs'

export class ToolError extends Error {}

export const TOOL_NAME = 'propose_automation'
/** The second tool on the same server / CLI: new Helm instructions as a card (Settings > Instructions). */
export const INSTRUCTIONS_TOOL = 'propose_instructions'
/** Only in a dot's chat (HELM_DOT=1): its setup interview, as cards the user confirms. */
export const SETUP_TOOL = 'propose_setup'

const SCHEDULE_HELP =
  'One of: {"kind":"minutes","every":15} (1,2,5,10,15,20,30), {"kind":"hours","every":6} (1,2,3,4,6,8,12), {"kind":"daily","time":"9:00"}, {"kind":"weekdays","time":"8:00"}, {"kind":"weekly","days":[1,4],"time":"10:00"} (0 = Sunday), {"kind":"cron","expr":"0 8 * * 1-5"}. Times are 24-hour, local.'

export const TOOLS = [
  {
    name: TOOL_NAME,
    description:
      'Suggest a scheduled automation to the user. Tinihero shows it as a card with Create and Edit buttons; nothing is created until they click. Write the prompt as a handoff another person could run alone: ## Goal, ## Context, ## Steps (numbered), ## Done when, ## Never (read only unless the job is to fix something).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Short name, like "Morning site check".' },
        prompt: { type: 'string', description: 'What the AI does on every run (the handoff).' },
        schedule: { type: 'object', description: SCHEDULE_HELP },
        folder: { type: 'string', description: 'Full path of the folder it works in. Leave out to use this chat’s folder.' }
      },
      required: ['name', 'prompt', 'schedule'],
      additionalProperties: false
    }
  },
  {
    name: INSTRUCTIONS_TOOL,
    description:
      "Suggest new Tinihero instructions (the user's system prompt) as a card with the changed lines marked; nothing is saved until they click Save. Plain text per section, short bullet lines, under about 400 words in all. Leave out a section to keep it as it is.",
    inputSchema: {
      type: 'object',
      properties: {
        sections: {
          type: 'object',
          properties: {
            about: { type: 'string', description: 'About the user: who they are, their business, their usual stack.' },
            talk: { type: 'string', description: 'How Tinihero talks: length, words, tone.' },
            work: { type: 'string', description: 'How Tinihero works: saves, checks, proof.' },
            safety: { type: 'string', description: 'What it must never do without their yes.' },
            other: { type: 'string', description: 'Everything else (the opening line, design rules, helpers).' }
          },
          additionalProperties: false
        }
      },
      required: ['sections'],
      additionalProperties: false
    }
  }
]

/** propose_setup's definition (listed only in a dot's chat). */
export const SETUP_TOOL_DEF = {
  name: SETUP_TOOL,
  description:
    'Your setup, shown to the user as cards in this chat; nothing is saved until they press a button. A question card goes alone (one question at a time); every other card of your setup goes together in ONE call: as soon as you know what to do, propose the whole setup at once (job, each app, each schedule or watch, ai, done), never one card per turn. Card kinds: question (a question with 2-6 short suggested answers; goes alone; multi: true when more than one answer can apply), job (your job in your own words: role = one line, text = the full job you will follow), app (a connector you need, like "gmail" or "github", with why), schedule (when you run by yourself + the task), watch (code checks something and wakes you on a hit: "site" with the address, "github" with owner/repo, "email" with the senders; "every" = minutes between checks, default 5: use what the user asked for), ai (the AI you suggest: brain claude|deepseek|cli + model; for claude the model is haiku, sonnet, opus or fable), done (setup is finished, with a one-line summary). After calling it, stop and wait for their answer.',
  inputSchema: {
    type: 'object',
    properties: {
      cards: {
        type: 'array',
        description: '1 to 10 cards (one question alone, or the whole setup together). Each is an object with "kind" and the fields of that kind.',
        items: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['question', 'job', 'app', 'schedule', 'watch', 'ai', 'done'] },
            question: { type: 'string' },
            options: { type: 'array', items: { type: 'string' } },
            multi: { type: 'boolean', description: 'question: true = the user may pick several answers (Choose all that apply)' },
            role: { type: 'string' },
            text: { type: 'string' },
            app: { type: 'string' },
            schedule: { type: 'object', description: SCHEDULE_HELP },
            watch: { type: 'string', enum: ['site', 'github', 'email'] },
            target: { type: 'string' },
            task: { type: 'string' },
            every: { type: 'number', description: 'watch: minutes between checks (1 to 1440, default 5)' },
            brain: { type: 'string', enum: ['claude', 'deepseek', 'cli'] },
            model: { type: 'string' },
            why: { type: 'string' },
            summary: { type: 'string' }
          },
          required: ['kind']
        }
      }
    },
    required: ['cards'],
    additionalProperties: false
  }
}

/** The tools this chat gets: propose_setup only in a dot's chat. */
export function toolsFor(env = process.env) {
  return env.HELM_DOT === '1' ? [...TOOLS, SETUP_TOOL_DEF] : TOOLS
}

/** propose_setup: the tool's answer text, or a ToolError the AI can act on. */
export function proposeSetup(input) {
  try {
    const p = validateSetupProposal(input)
    for (const c of p.cards) {
      if (c.kind !== 'schedule') continue
      const raw = /** @type {any} */ (c.schedule)
      if (typeof raw.time === 'string' && !parseTime(raw.time)) throw new Error(`"${raw.time}" is not a time: use 24-hour times like "9:00" or "16:30".`)
      c.schedule = normalizeSchedule(raw)
      const problem = scheduleProblem(c.schedule)
      if (problem) throw new Error(problem)
    }
    return setupReply(p)
  } catch (err) {
    throw new ToolError(err instanceof Error ? err.message : String(err))
  }
}

/** The tool's answer text, or a ToolError the AI can act on. */
export function propose(input, now = Date.now()) {
  try {
    return proposalReply(validateProposal(input), now)
  } catch (err) {
    throw new ToolError(err instanceof Error ? err.message : String(err))
  }
}

/** propose_instructions: the tool's answer text, or a ToolError the AI can act on. */
export function proposeInstructions(input) {
  try {
    return instructionsReply(validateInstructionsProposal(input))
  } catch (err) {
    throw new ToolError(err instanceof Error ? err.message : String(err))
  }
}

export const CLI_HELP = `helm-automation propose: suggest a scheduled automation to the user (Tinihero shows a card; nothing is created until they click Create).
Pass ONE JSON object on stdin (a quoted heredoc keeps the prompt safe):
  helm-automation propose <<'JSON'
  {"name": "Morning site check", "schedule": {"kind": "weekdays", "time": "8:00"}, "prompt": "## Goal\\n..."}
  JSON
Fields: name, prompt (a handoff: ## Goal, ## Context, ## Steps, ## Done when, ## Never), schedule, folder (optional full path).
schedule: ${SCHEDULE_HELP}

helm-automation propose-instructions: suggest new Tinihero instructions (a card; nothing is saved until they click Save).
  helm-automation propose-instructions <<'JSON'
  {"sections": {"about": "- Runs a bakery.", "talk": "- Short, plain English."}}
  JSON
sections: any of about, talk, work, safety, other (plain text, short bullet lines, under about 400 words in all).

helm-automation propose-setup (a ${DOT_NAME.dot}'s chat only): your setup as cards the user confirms (nothing is saved until they press a button).
  helm-automation propose-setup <<'JSON'
  {"cards": [{"kind": "app", "app": "gmail", "why": "To draft replies"}, {"kind": "schedule", "schedule": {"kind": "weekly", "days": [1], "time": "9:00"}, "task": "Chase late invoices", "why": "Once a week is enough"}]}
  JSON
card kinds: question {question, options: 2-6 short answers, multi: true if several can apply; alone}, job {role, text}, app {app, why}, schedule {schedule, task, why}, watch {watch: site|github|email, target, task, why}, ai {brain: claude|deepseek|cli, model, why}, done {summary}.`

/**
 * argv (after the program) + stdin text -> the tool input.
 * `propose '<json>'` also works; stdin is used when no JSON argument is given.
 */
export function parseCli(argv, stdinText) {
  const [command, ...rest] = argv
  if (!command || command === 'help' || command === '--help' || command === '-h') return { help: true }
  if (command !== 'propose' && command !== 'propose-instructions' && command !== 'propose-setup') throw new ToolError(`Unknown command "${command}". Use: helm-automation propose, propose-instructions or propose-setup (JSON on stdin).`)
  const text = (rest.join(' ').trim() || String(stdinText ?? '')).trim()
  if (!text) throw new ToolError('Give the automation as one JSON object on stdin. Run `helm-automation help` for an example.')
  try {
    return { input: JSON.parse(text), tool: command === 'propose-instructions' ? INSTRUCTIONS_TOOL : command === 'propose-setup' ? SETUP_TOOL : TOOL_NAME }
  } catch {
    throw new ToolError('That is not valid JSON. Pass one JSON object on stdin with a quoted heredoc (<<\'JSON\' ... JSON).')
  }
}
