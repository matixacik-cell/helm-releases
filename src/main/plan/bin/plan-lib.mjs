// @ts-check
/**
 * Pure helpers of helm-plan (no I/O), shared by the CLI and Helm's unit tests.
 * An item: { id: "1", text: "Read the code", status: "pending" | "in_progress" | "done" }.
 */

export const PLAN_HELP = `helm-plan: keep a short plan the user watches as a checklist (3-7 items).
  helm-plan set "First step" "Second step" ...   replace the whole plan
  helm-plan add "Another step" ...              add items at the end
  helm-plan start <n>                           item n is being worked on now
  helm-plan done <n> [<n> ...]                  items are finished (also: check)
  helm-plan undo <n>                            back to not started
  helm-plan remove <n>                          drop an item
  helm-plan clear                               no plan
  helm-plan show                                print the plan`

const MAX_ITEMS = 20
const MAX_TEXT = 160

/** @param {string} s */
const clean = (s) => s.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)

/**
 * @typedef {{ id: string, text: string, status: 'pending' | 'in_progress' | 'done' }} PlanItem
 */

/**
 * @param {PlanItem[]} items
 * @param {string[]} args
 * @returns {PlanItem[]}
 */
function pick(items, args) {
  if (args.length === 0) throw new Error('Say which item, by number (helm-plan show lists them).')
  const out = []
  for (const a of args) {
    const it = items.find((i) => i.id === String(a).replace(/^#/, ''))
    if (!it) throw new Error(`There is no item ${a} in the plan (helm-plan show lists them).`)
    out.push(it)
  }
  return out
}

/** @param {PlanItem[]} items */
function nextId(items) {
  return String(items.reduce((m, i) => Math.max(m, Number(i.id) || 0), 0) + 1)
}

/**
 * Apply one command. Returns the same array when nothing changed (show).
 * @param {PlanItem[]} items
 * @param {string} command
 * @param {string[]} args
 * @returns {PlanItem[]}
 */
export function applyPlanCommand(items, command, args) {
  switch (command) {
    case 'show':
    case 'list':
      return items
    case 'set': {
      const texts = args.map(clean).filter(Boolean).slice(0, MAX_ITEMS)
      if (texts.length === 0) throw new Error('Give the plan items: helm-plan set "First step" "Second step"')
      return texts.map((text, i) => ({ id: String(i + 1), text, status: 'pending' }))
    }
    case 'add': {
      const texts = args.map(clean).filter(Boolean)
      if (texts.length === 0) throw new Error('Give the item to add: helm-plan add "Another step"')
      const out = [...items]
      for (const text of texts) if (out.length < MAX_ITEMS) out.push({ id: nextId(out), text, status: 'pending' })
      return out
    }
    case 'start': {
      const [it] = pick(items, args.slice(0, 1))
      return items.map((i) => (i === it ? { ...i, status: 'in_progress' } : i))
    }
    case 'done':
    case 'check': {
      const done = new Set(pick(items, args))
      return items.map((i) => (done.has(i) ? { ...i, status: 'done' } : i))
    }
    case 'undo':
    case 'uncheck': {
      const back = new Set(pick(items, args))
      return items.map((i) => (back.has(i) ? { ...i, status: 'pending' } : i))
    }
    case 'remove': {
      const gone = new Set(pick(items, args))
      return items.filter((i) => !gone.has(i))
    }
    case 'clear':
      return []
    default:
      throw new Error(`Unknown command "${command}".\n${PLAN_HELP}`)
  }
}

const MARK = { pending: ' ', in_progress: '>', done: 'x' }

/**
 * The checklist every command prints (Helm parses these exact lines back).
 * @param {PlanItem[]} items
 */
export function formatPlan(items) {
  if (items.length === 0) return 'Plan: (empty)'
  const done = items.filter((i) => i.status === 'done').length
  return [`Plan: ${done} of ${items.length} done`, ...items.map((i) => `[${MARK[i.status] ?? ' '}] ${i.id}. ${i.text}`)].join('\n')
}
