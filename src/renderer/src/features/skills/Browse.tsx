/**
 * The detail sheet of a skill on the market list (Extensions > Skills): the short install card (what it does,
 * who made it, source, folder, version, licence, scripts and what they need, an example), the one question
 * (every chat or only when picked, "Only when I pick it" first), one Install click, then the SKILL.md itself.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { useEscapeLayer } from '../../lib/popover'
import { ArrowUpRight, Check, Copy, X } from 'lucide-react'
import { DEFAULT_MARKET_MODE, type InstalledSkill, type MarketMode, type MarketSkill } from '@shared/skill-market'
import { useController } from '../../state/controller'
import { Button } from '../../components/settings/ui'
import { Markdown } from '../../components/Markdown'
import { cx } from '../../components/ui/cx'
import type { SkillLook } from './icons'
import { SkillTile } from './SkillTile'
import { marketActions } from './market-api'

const short = (sha: string) => sha.slice(0, 7)
const repoUrl = (s: Pick<MarketSkill, 'repo' | 'folder' | 'commit'>) => `https://github.com/${s.repo}/tree/${s.commit}/${s.folder}`

/** The right-hand sheet: the install card, the question, Install, then SKILL.md. */
export function MarketSheet({
  skill,
  look,
  installed,
  onClose,
  onInstalled
}: {
  skill: MarketSkill | null
  look?: SkillLook
  installed?: InstalledSkill
  onClose: () => void
  onInstalled: (s: InstalledSkill) => void
}) {
  const ctl = useController()
  const [mode, setMode] = useState<MarketMode>(DEFAULT_MARKET_MODE)
  const [busy, setBusy] = useState(false)
  useEffect(() => setMode(DEFAULT_MARKET_MODE), [skill?.id])
  // Escape closes the sheet, never the page behind it (the app would read the key as Back).
  useEscapeLayer(!!skill, onClose)
  useEffect(() => {
    if (!skill) return
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="menu"]')) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [skill, onClose])
  if (!skill) return null
  const install = async () => {
    setBusy(true)
    try {
      const s = await marketActions.install(skill.id, mode)
      ctl.refreshCommands()
      ctl.showToast(`Installed /${s.name}. ${s.mode === 'every-chat' ? 'New chats know about it.' : 'Pick it from the / menu when you want it.'}`)
      onInstalled(s)
    } catch (err) {
      ctl.showToast(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Tinihero could not install that skill.')
    } finally {
      setBusy(false)
    }
  }
  const scripts = skill.scripts
  return (
    <aside
      key={skill.id}
      role="dialog"
      aria-label={`${skill.name} details`}
      data-market-sheet={skill.name}
      className="ux-side-in absolute top-[60px] right-[8px] bottom-[8px] z-[20] flex w-[440px] flex-col overflow-hidden rounded-[12px] border border-line3 bg-pop"
    >
      <div className="flex items-start gap-[12px] border-b border-line px-[18px] pt-[18px] pb-[16px]">
        {look && <SkillTile look={look} size={42} />}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[16px] leading-[22px] font-medium text-fg">{skill.name}</h2>
          <p className="mt-[2px] truncate text-[12.5px] text-fg3">By {skill.by}</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded-[6px] p-[5px] text-fg3 hover:text-fg">
          <X size={15} strokeWidth={1.6} />
        </button>
      </div>
      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[18px] py-[16px]">
        <section className="rounded-[12px] border border-line2 bg-raised px-[14px] py-[13px]" data-install-card>
          <p className="text-[13px] leading-[20px] text-fg selectable">{skill.description || 'No description.'}</p>
          <dl className="mt-[12px] grid grid-cols-[88px_1fr] gap-x-[12px] gap-y-[7px] text-[12.5px] leading-[18px]">
            <Fact label="Made by">
              <span className="flex min-w-0 items-center gap-[7px]">
                {look && <SkillTile look={look} size={18} radius={5} />}
                <span className="truncate">{skill.by}</span>
              </span>
            </Fact>
            <Fact label="Source">
              <button
                type="button"
                className="inline-flex max-w-full items-center gap-[3px] truncate text-link hover:underline"
                onClick={() => void ctl.host.openExternal?.(repoUrl(skill)).catch(() => undefined)}
                data-market-source
              >
                <span className="truncate">{skill.repo}</span>
                <ArrowUpRight size={12} strokeWidth={1.8} className="shrink-0" />
              </button>
            </Fact>
            <Fact label="Folder">
              <span className="font-mono text-[12px] text-fg2 selectable">{skill.folder}</span>
            </Fact>
            <Fact label="Version">
              <span className="font-mono text-[12px] text-fg2 selectable" title={skill.commit}>
                {short(skill.commit)}
              </span>
            </Fact>
            <Fact label="Licence">{skill.license || 'No licence found'}</Fact>
            <Fact label="Scripts">
              {scripts.length === 0 ? (
                'None. Instructions only.'
              ) : (
                <span data-market-scripts>
                  Includes {scripts.length === 1 ? '1 script' : `${scripts.length} scripts`} the AI may run:
                  <span className="mt-[4px] flex flex-wrap gap-[4px]">
                    {scripts.slice(0, 12).map((p) => (
                      <code key={p} className="rounded-[5px] border border-line2 bg-app px-[5px] font-mono text-[11.5px] leading-[18px] text-fg2">
                        {p.split('/').pop()}
                      </code>
                    ))}
                    {scripts.length > 12 && <span className="text-fg4">and {scripts.length - 12} more</span>}
                  </span>
                </span>
              )}
            </Fact>
            {skill.programs.length > 0 && (
              <Fact label="Needs">{`${joinWords(skill.programs)} on your computer. If one is missing, the AI tells you how to get it and never installs anything by itself.`}</Fact>
            )}
          </dl>
          <div className="mt-[12px]">
            <div className="mb-[5px] text-[12px] text-fg4">Try typing</div>
            <Example text={skill.example} />
          </div>
        </section>

        <section className="mt-[20px]">
          <h3 className="mb-[8px] text-[12px] font-medium text-fg4">SKILL.md</h3>
          <div className="market-md text-[13px] leading-[20px] text-fg2 selectable" data-market-skillmd>
            <Markdown text={skill.body || '_This SKILL.md is empty._'} />
          </div>
        </section>
      </div>
      <div className="border-t border-line px-[18px] pt-[14px] pb-[16px]" data-install-footer>
        {skill.builtIn ? (
          <p className="text-[12.5px] leading-[18px] text-fg3" data-market-builtin>
            Tinihero already has this one built in as <span className="font-mono text-fg2">/{skill.builtIn}</span>. Nothing to install.
          </p>
        ) : installed ? (
          <p className="flex items-start gap-[6px] text-[12.5px] leading-[18px] text-fg3" data-market-installed>
            <Check size={14} strokeWidth={2} className="mt-[2px] shrink-0 text-action" />
            <span>
              Installed as <span className="font-mono text-fg2">/{installed.name}</span>, {installed.mode === 'every-chat' ? 'used in every chat' : 'only when you pick it'}. Change it on Yours.
            </span>
          </p>
        ) : (
          <>
            <div role="radiogroup" aria-label="How should chats use it?" className="flex flex-col gap-[6px]" data-mode-question>
              <div className="mb-[2px] text-[13px] font-medium text-fg">How should chats use it?</div>
              <ModeOption value="when-picked" current={mode} onPick={setMode} title="Only when I pick it" text={`Pick /${skill.name} from the / menu when you want it. Chats stay lean.`} />
              <ModeOption value="every-chat" current={mode} onPick={setMode} title="Use in every chat" text="The AI hears about it in every chat and uses it when the job fits." />
            </div>
            <Button tone="primary" className="mt-[12px] h-[34px] w-full justify-center" onClick={() => void install()} disabled={busy} data-market-install>
              {busy ? 'Installing…' : 'Install'}
            </Button>
          </>
        )}
      </div>
    </aside>
  )
}

const joinWords = (w: readonly string[]) => (w.length <= 1 ? (w[0] ?? '') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`)

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-fg4">{label}</dt>
      <dd className="min-w-0 text-fg2">{children}</dd>
    </>
  )
}

export function Example({ text }: { text: string }) {
  const ctl = useController()
  return (
    <div className="flex items-center gap-[8px]">
      <code className="min-w-0 flex-1 truncate rounded-[7px] border border-line2 bg-app px-[10px] py-[6px] font-mono text-[12.5px] text-fg selectable" title={text}>
        {text}
      </code>
      <Button
        tone="ghost"
        aria-label="Copy the example"
        onClick={() => void (ctl.host.copyText ? ctl.host.copyText(text) : navigator.clipboard.writeText(text)).then(() => ctl.showToast('Copied the example')).catch(() => undefined)}
      >
        <Copy size={13} strokeWidth={1.6} />
      </Button>
    </div>
  )
}

/** One choice of the every-chat question: a whole row you can click, a real radio circle on the left. */
export function ModeOption({ value, current, onPick, title, text }: { value: MarketMode; current: MarketMode; onPick: (m: MarketMode) => void; title: string; text: string }) {
  const on = value === current
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      data-mode={value}
      onClick={() => onPick(value)}
      className={cx(
        'flex w-full items-start gap-[10px] rounded-[10px] border px-[12px] py-[9px] text-left',
        on ? 'border-focus bg-ink/[0.04]' : 'border-line2'
      )}
    >
      <span className={cx('mt-[2px] grid h-[16px] w-[16px] shrink-0 place-items-center rounded-full border transition-colors duration-150', on ? 'border-fg2' : 'border-line3')}>
        <span className={cx('h-[8px] w-[8px] rounded-full bg-fg transition-transform duration-150', on ? 'scale-100' : 'scale-0')} />
      </span>
      <span className="min-w-0">
        <span className="block text-[13px] leading-[19px] text-fg">{title}</span>
        <span className="block text-[12px] leading-[17px] text-fg3">{text}</span>
      </span>
    </button>
  )
}
