/**
 * The flat "/" command menu above the composer (Codex style): one row per
 * command with a one-line description, grouped Commands / Skills / Your commands.
 * Focus stays in the message box; the Composer drives the keys (lib/slash.ts).
 */
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { Target,
  CircleHelp,
  Eraser,
  FileDiff,
  Gauge,
  Globe,
  Hand,
  Check,
  ListChecks,
  Shrink,
  Square,
  SquarePen,
  Undo2,
  Users,
  Zap,
  Plug,
  Cable,
  LayoutGrid
} from 'lucide-react'
import type { BuiltinName, SlashItem } from '../lib/slash'
import { cx } from './ui/cx'
import { distinctIcons, type Icon } from '../lib/distinct-icons'
import { skillLooks } from '../features/skills/icons'
import { SkillTile } from '../features/skills/SkillTile'
import { hueOf } from './ui/HueTile'

/** Each built-in command's own icon (exported: the Skills page's Built in cards use the same ones). */
export const BUILTIN_ICON: Record<BuiltinName, Icon> = {
  new: SquarePen,
  model: Zap,
  effort: Gauge,
  access: Hand,
  plan: ListChecks,
  goal: Target,
  clear: Eraser,
  compact: Shrink,
  undo: Undo2,
  review: FileDiff,
  browser: Globe,
  stop: Square,
  join: Users,
  mcp: Plug,
  connectors: Cable,
  skills: LayoutGrid,
  help: CircleHelp
}

const GROUP: Record<SlashItem['kind'], string> = { builtin: 'Commands', skill: 'Skills', custom: 'Your commands', arg: '' }

/**
 * Icons for every row: built-ins keep theirs, skills and commands get their own
 * (picked over the whole catalog, so a row keeps its icon while the user filters), never a repeat.
 */
function rowIcons(rows: readonly SlashItem[], all: readonly SlashItem[]): ReactNode[] {
  // Skills: the same icon and hue as on the Skills page (by name). Commands: picked from their words.
  const skills = all.filter((r) => r.kind === 'skill')
  const looks = skillLooks(skills.map((r) => ({ key: r.name, name: r.name, text: `${r.name} ${r.description}`, ...(r.kind === 'skill' ? { ...(r.publisher ? { publisher: r.publisher } : {}), ...(r.publisherKind ? { publisherKind: r.publisherKind } : {}), ...(r.helmOwn ? { helmOwn: true } : {}) } : {}) })))
  const custom = all.filter((r) => r.kind === 'custom')
  const picked = distinctIcons(
    custom.map((r) => `${r.name} ${r.description}`),
    [...Object.values(BUILTIN_ICON), ...[...looks.values()].map((l) => l.icon)]
  )
  const byKey = new Map(custom.map((r, i) => [r.name, picked[i]!]))
  return rows.map((r) => {
    if (r.kind === 'builtin') {
      const I = BUILTIN_ICON[r.name]
      return r.name === 'stop' ? <I size={13} strokeWidth={1.6} /> : <I size={15} strokeWidth={1.5} />
    }
    if (r.kind === 'skill') {
      const colon = r.name.indexOf(':')
      const look = looks.get(r.name)!
      // A plugin's skills share the plugin's hue, like on the Skills page.
      return <SkillTile look={colon > 0 ? { ...look, hue: hueOf(r.name.slice(0, colon)) } : look} size={20} radius={5} />
    }
    const I = r.kind === 'arg' ? null : byKey.get(r.name)
    if (I) return <I size={15} strokeWidth={1.5} />
    return r.kind === 'arg' && r.selected ? <Check size={14} strokeWidth={1.6} /> : null
  })
}

export function SlashMenu(props: {
  rows: readonly SlashItem[]
  /** The whole catalog (icons are picked over it, so they stay put while the user filters). */
  all?: readonly SlashItem[]
  active: number
  stage: 'name' | 'arg'
  onHover: (index: number) => void
  onPick: (row: SlashItem) => void
}) {
  const list = useRef<HTMLDivElement | null>(null)
  const icons = useMemo(() => rowIcons(props.rows, props.all ?? props.rows), [props.rows, props.all])
  useEffect(() => {
    list.current?.querySelector(`#slash-row-${props.active}`)?.scrollIntoView({ block: 'nearest' })
  }, [props.active])

  return (
    <div className="absolute inset-x-0 bottom-full z-[60] mb-[8px] pop-in" style={{ ['--pop-from' as string]: '4px' }} data-slash-menu>
      <div className="overflow-hidden rounded-[10px] border border-line3 bg-pop">
        <div ref={list} id="slash-menu" role="listbox" aria-label="Commands" className="max-h-[min(340px,46vh)] overflow-y-auto p-[4px]">
          {props.rows.map((row, i) => {
            const prev = props.rows[i - 1]
            const header = props.stage === 'name' && (!prev || prev.kind !== row.kind) ? GROUP[row.kind] : ''
            const on = i === props.active
            return (
              <div key={`${row.kind}:${row.name}`}>
                {header && <div className={cx('px-[9px] pb-[3px] text-[11.5px] text-fg4', i === 0 ? 'pt-[4px]' : 'pt-[9px]')}>{header}</div>}
                <div
                  id={`slash-row-${i}`}
                  role="option"
                  aria-selected={on}
                  data-slash-row={row.name}
                  onMouseMove={() => !on && props.onHover(i)}
                  onMouseDown={(e) => {
                    e.preventDefault() // keep the message box focused
                    props.onPick(row)
                  }}
                  className={cx(
                    'flex h-[32px] cursor-default items-center gap-[10px] rounded-[6px] px-[9px] transition-colors duration-75',
                    on ? 'bg-ink/[0.07]' : ''
                  )}
                >
                  <span className={cx('flex h-[20px] w-[20px] shrink-0 items-center justify-center', on ? 'text-fg' : 'text-fg2')}>{icons[i]}</span>
                  <span className="shrink-0 text-[13px] text-fg">
                    {row.kind === 'arg' ? row.name : `/${row.name}`}
                    {row.kind === 'builtin' && row.argHint && <span className="ml-[6px] text-fg4">{row.argHint}</span>}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12.5px] text-fg3">{row.description}</span>
                </div>
              </div>
            )
          })}
        </div>
        <div className="flex h-[28px] items-center gap-[12px] border-t border-line px-[13px] text-[11.5px] text-fg4">
          <span>↑↓ to move</span>
          <span>Enter to pick</span>
          <span>Tab to fill in</span>
          <span className="ml-auto">Esc to close</span>
        </div>
      </div>
    </div>
  )
}
