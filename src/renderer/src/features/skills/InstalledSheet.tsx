/**
 * The sheet for something you have (Installed): a skill, a command or a built-in. For a market skill also
 * how chats use it, a waiting update, what changed, where it came from and Remove. Plus "New command".
 */
import { DATA_NAME } from '@shared/edition'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useEscapeLayer } from '../../lib/popover'
import { ArrowUpRight, Copy, Plus, X } from 'lucide-react'
import { changeSummary, type InstalledSkill, type MarketMode } from '@shared/skill-market'
import { useController } from '../../state/controller'
import { Button, Switch, TextField } from '../../components/settings/ui'
import { Menu } from '../../components/ui/Menu'
import { fileManager } from '../../lib/platform'
import type { SkillCard } from './groups'
import type { SkillLook } from './icons'
import { SkillTile } from './SkillTile'
import { ModeOption } from './Browse'
import { ago, marketActions, useInstalledSkills } from './market-api'
import { ownerOf } from './Publisher'

/** The right-hand sheet for one skill or command. */
export function SkillSheet({ card, market, look, onClose, onEnable }: { card: SkillCard | null; market?: InstalledSkill; look?: SkillLook; onClose: () => void; onEnable: (c: SkillCard, on: boolean) => void }) {
  const ctl = useController()
  const [last, setLast] = useState<SkillCard | null>(card)
  useEffect(() => {
    if (card) setLast(card)
  }, [card])
  // Escape closes the sheet, never the page behind it (the app would read the key as Back).
  useEscapeLayer(!!card, onClose)
  useEffect(() => {
    if (!card) return
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="menu"]')) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [card, onClose])
  const c = card ?? last
  if (!card || !c) return null
  const usage = `/${c.name}`
  return (
    <aside
      key={c.key}
      role="dialog"
      aria-label={`${c.title} details`}
      data-skill-sheet={c.name}
      className="ux-side-in absolute top-[60px] right-[8px] bottom-[8px] z-[20] flex w-[372px] flex-col overflow-hidden rounded-[12px] border border-line3 bg-pop"
    >
      <div className="flex items-start gap-[12px] border-b border-line px-[18px] pt-[18px] pb-[16px]">
        {look && <SkillTile look={look} size={42} />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[16px] leading-[22px] font-medium text-fg">{c.kind === 'skill' ? c.title : usage}</h2>
          {c.helm ? (
            <p className="mt-[2px] truncate text-[12.5px] text-fg3">{c.publisher ? `Built into Tinihero, from ${c.publisher === 'anthropics' ? 'Anthropic' : c.publisher}` : 'Built into Tinihero'}</p>
          ) : c.market && market ? (
            <p className="mt-[2px] truncate text-[12.5px] text-fg3">{market.origin === 'folder' ? 'Added from a folder' : `By ${market.by ?? ownerOf(market.repo)}, from the skill market`}</p>
          ) : (
            <p className="mt-[2px] truncate text-[12.5px] text-fg3">{c.kind === 'builtin' ? 'Built into Tinihero' : c.kind === 'command' ? 'Your command' : c.source ? `From the ${c.source} plugin` : 'Your skill'}</p>
          )}
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded-[6px] p-[5px] text-fg3 hover:text-fg">
          <X size={15} strokeWidth={1.6} />
        </button>
      </div>
      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[18px] py-[16px]">
        <SheetSection title="What it does">
          <p className="text-[13px] leading-[20px] whitespace-pre-wrap text-fg2 selectable">{c.details || 'No description.'}</p>
        </SheetSection>
        {c.market && market && <MarketTop skill={market} />}
        <SheetSection title="How to use it">
          <div className="flex items-center gap-[8px]">
            <code className="min-w-0 flex-1 truncate rounded-[7px] border border-line2 bg-app px-[10px] py-[6px] font-mono text-[12.5px] text-fg selectable">{usage}</code>
            <Button
              tone="ghost"
              aria-label={`Copy ${usage}`}
              onClick={() => void (ctl.host.copyText ? ctl.host.copyText(usage) : navigator.clipboard.writeText(usage)).then(() => ctl.showToast(`Copied ${usage}`)).catch(() => undefined)}
            >
              <Copy size={13} strokeWidth={1.6} />
            </Button>
          </div>
          <p className="mt-[8px] text-[12.5px] leading-[18px] text-fg3">
            {c.market && market?.mode === 'every-chat'
              ? 'The AI hears about it in every chat and uses it when the job fits. You can also pick it from the / menu.'
              : c.onlyWhenAsked
              ? 'The AI uses it only when you ask to be questioned about a plan or idea. You can also type it in the message box or pick it from the / menu.'
              : c.helm
              ? 'The AI uses it by itself when the job fits. You can also type it in the message box or pick it from the / menu.'
              : c.kind === 'skill'
              ? 'Type it in the message box or pick it from the / menu: it becomes a chip, and the AI reads this skill before it answers.'
              : c.kind === 'command'
                ? 'Pick it from the / menu: its text goes into the message box, ready to send.'
                : 'Type it in the message box.'}
          </p>
        </SheetSection>
        {c.path && (
          <SheetSection title="File">
            <p className="truncate font-mono text-[12px] leading-[18px] text-fg3 selectable" title={c.path}>
              {c.path}
            </p>
            <div className="mt-[8px] flex gap-[8px]">
              <Button onClick={() => void ctl.host.reveal?.(c.path!).catch(() => ctl.showToast('That file is gone.'))}>Reveal in {fileManager()}</Button>
              <Button tone="ghost" onClick={() => void ctl.host.openSkillFile?.(c.path!).catch(() => ctl.showToast('Tinihero could not open that file.'))}>
                Open
              </Button>
            </div>
          </SheetSection>
        )}
        {c.market && market && <MarketBottom skill={market} />}
      </div>
      {c.kind !== 'builtin' && (
        <div className="flex items-center gap-[12px] border-t border-line px-[18px] py-[14px]" data-setting={`skill-${c.name}`}>
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] text-fg">Enabled</div>
            <div className="text-[12.5px] text-fg3">{c.market ? (c.enabled ? 'Shows in the / menu.' : 'Hidden from the / menu and from what the AI is told. Nothing is deleted.') : c.helm ? (c.enabled ? (c.onlyWhenAsked ? 'The AI uses it only when you ask. Shows in the / menu.' : 'The AI uses it when the job fits. Shows in the / menu.') : 'The AI will not use it. Hidden from the / menu.') : c.enabled ? 'Shows in the / menu.' : 'Hidden from the / menu. Nothing is deleted.'}</div>
          </div>
          <Switch label={`Enable ${usage}`} checked={c.enabled} onChange={(v) => onEnable(c, v)} />
        </div>
      )}
    </aside>
  )
}

function SheetSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-[20px] last:mb-0">
      <h3 className="mb-[7px] text-[12px] font-medium tracking-[0.01em] text-fg4">{title}</h3>
      {children}
    </section>
  )
}

/** "New command": a name field that grows out of the button. */
export function NewCommand() {
  const ctl = useController()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const btn = useRef<HTMLButtonElement | null>(null)
  const input = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (open) requestAnimationFrame(() => input.current?.focus())
  }, [open])
  const create = async () => {
    const n = name.trim()
    if (!n || !ctl.host.newCommand) return
    setBusy(true)
    try {
      const path = await ctl.host.newCommand(n)
      const file = path.split(/[\\/]/).pop()?.replace(/\.md$/i, '') ?? n
      setOpen(false)
      setName('')
      ctl.refreshCommands()
      ctl.showToast(`Made /${file}. Write what it should say and save.`)
    } catch {
      ctl.showToast('Tinihero could not make that command.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button ref={btn} onClick={() => setOpen((o) => !o)} aria-haspopup="dialog" aria-expanded={open} data-new-command>
        <Plus size={14} strokeWidth={1.8} />
        New command
      </Button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} align="end" width={300} label="New command">
        <form
          className="p-[8px]"
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <div className="text-[13px] font-medium text-fg">New command</div>
          <p className="mt-[2px] mb-[10px] text-[12px] leading-[17px] text-fg3">A saved message you send with /name. Tinihero opens the file so you can write it.</p>
          <div className="flex gap-[6px]">
            <TextField ref={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="fix-typos" aria-label="Command name" className="flex-1" />
            <Button tone="primary" type="submit" disabled={!name.trim() || busy}>
              Create
            </Button>
          </div>
        </form>
      </Menu>
    </>
  )
}

const cleanError = (err: unknown, fallback: string) => (err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : fallback)

/** An installed market skill on Yours, upper part: how chats use it, a waiting update, what changed. */
function MarketTop({ skill }: { skill: InstalledSkill }) {
  const ctl = useController()
  const m = useInstalledSkills()
  const busy = m.busy.has(skill.name)
  const setMode = (mode: MarketMode) => {
    if (mode === skill.mode) return
    void marketActions
      .setMode(skill.name, mode)
      .then(() => ctl.showToast(mode === 'every-chat' ? `New chats hear about /${skill.name}.` : `/${skill.name} now waits until you pick it.`))
      .catch((e) => ctl.showToast(cleanError(e, 'Tinihero could not change that.')))
  }
  const change = skill.lastChange
  return (
    <>
      <SheetSection title="How chats use it">
        <div role="radiogroup" aria-label="How chats use it" className="flex flex-col gap-[6px]" data-mode-question>
          <ModeOption value="when-picked" current={skill.mode} onPick={setMode} title="Only when I pick it" text={`Pick /${skill.name} from the / menu when you want it. Chats stay lean.`} />
          <ModeOption value="every-chat" current={skill.mode} onPick={setMode} title="Use in every chat" text="The AI hears about it in every chat and uses it when the job fits." />
        </div>
        <p className="mt-[6px] text-[12px] text-fg4">Applies to new chats.</p>
      </SheetSection>
      {skill.update && (
        <SheetSection title="Update ready">
          <div className="rounded-[10px] border border-line2 bg-raised px-[12px] py-[10px]" data-market-update>
            <p className="text-[13px] leading-[19px] text-fg">{skill.update.message || 'A newer version is out.'}</p>
            <p className="mt-[2px] text-[12px] leading-[17px] text-fg4">
              {skill.repo} at <span className="font-mono">{skill.update.commit.slice(0, 7)}</span>. This source is not on Tinihero’s trusted list, so the update waits for you.
            </p>
            <Button
              tone="primary"
              className="mt-[10px]"
              disabled={busy}
              data-market-update-button
              onClick={() =>
                void marketActions
                  .update(skill.name)
                  .then(() => (ctl.refreshCommands(), ctl.showToast(`Updated /${skill.name}.`)))
                  .catch((e) => ctl.showToast(cleanError(e, 'Tinihero could not update that skill.')))
              }
            >
              {busy ? 'Updating…' : 'Update'}
            </Button>
          </div>
        </SheetSection>
      )}
      {change && (
        <SheetSection title="What changed">
          <div data-market-change>
            <p className="text-[13px] leading-[19px] text-fg">{change.message || 'A newer version.'}</p>
            <p className="mt-[2px] text-[12px] text-fg4">
              Updated {ago(Date.parse(change.at))}, {changeSummary(change.files).toLowerCase()}.
            </p>
            <ul className="mt-[6px] flex flex-col gap-[2px] font-mono text-[11.5px] leading-[17px] text-fg3">
              {change.files.added.slice(0, 6).map((f) => (
                <li key={`a${f}`}>+ {f}</li>
              ))}
              {change.files.changed.slice(0, 6).map((f) => (
                <li key={`c${f}`}>~ {f}</li>
              ))}
              {change.files.removed.slice(0, 6).map((f) => (
                <li key={`r${f}`}>− {f}</li>
              ))}
            </ul>
          </div>
        </SheetSection>
      )}
    </>
  )
}

/** An installed market skill on Yours, lower part: where it came from, Remove. */
function MarketBottom({ skill }: { skill: InstalledSkill }) {
  const ctl = useController()
  const m = useInstalledSkills()
  const busy = m.busy.has(skill.name)
  const [confirm, setConfirm] = useState(false)
  return (
    <>
      {skill.origin === 'folder' ? (
        <SheetSection title="Where it came from">
          <p className="text-[12.5px] leading-[18px] text-fg3 selectable">
            Copied from <span className="font-mono text-[12px] text-fg2">{skill.folder}</span>. A skill from a folder has no source to update from.
          </p>
        </SheetSection>
      ) : (
      <SheetSection title="Where it came from">
        <button
          type="button"
          className="inline-flex max-w-full items-center gap-[3px] text-[13px] text-link hover:underline"
          onClick={() => void ctl.host.openExternal?.(`https://github.com/${skill.repo}/tree/${skill.commit}/${skill.folder}`).catch(() => undefined)}
        >
          <span className="truncate">
            {skill.repo}/{skill.folder}
          </span>
          <ArrowUpRight size={12} strokeWidth={1.8} className="shrink-0" />
        </button>
        <p className="mt-[3px] text-[12px] leading-[17px] text-fg4">
          Version <span className="font-mono">{skill.commit.slice(0, 7)}</span>
          {skill.license ? `, ${skill.license} licence` : ', no licence found'}. {skill.trusted ? 'Updates install by themselves.' : 'Updates wait for your click.'}
          {skill.scripts.length > 0 && ` Includes ${skill.scripts.length === 1 ? '1 script' : `${skill.scripts.length} scripts`} the AI may run.`}
        </p>
      </SheetSection>
      )}
      <SheetSection title="Remove">
        {confirm ? (
          <div className="flex flex-wrap items-center gap-[8px]">
            <span className="text-[12.5px] text-fg3">Delete its folder in ~/{DATA_NAME}/Skills?</span>
            <Button
              tone="danger"
              disabled={busy}
              data-market-remove-confirm
              onClick={() =>
                void marketActions
                  .remove(skill.name)
                  .then(() => (ctl.refreshCommands(), ctl.showToast(`Removed /${skill.name}.`)))
                  .catch((e) => ctl.showToast(cleanError(e, 'Tinihero could not remove that skill.')))
              }
            >
              Remove
            </Button>
            <Button tone="ghost" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <Button tone="ghost" onClick={() => setConfirm(true)} data-market-remove>
            Remove skill
          </Button>
        )}
      </SheetSection>
    </>
  )
}
