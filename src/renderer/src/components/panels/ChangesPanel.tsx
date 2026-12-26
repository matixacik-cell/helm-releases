/**
 * The Changes panel: every turn of this chat that changed files, newest
 * first, and the red/blue diff of a turn with its Undo (the chat itself has no
 * "Edited N files" card any more: user).
 */
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ChevronDown, FileDiff, Search } from 'lucide-react'
import { parseDiff, type DiffFile } from '../../lib/diff'
import { firstDiffLines } from '../../lib/long-text'
import { DiffLines } from '../ui/DiffLines'
import { ShowAllLines } from '../ui/ShowAllLines'
import { changesTotals, fileCount } from '@shared/file-changes'
import { useController } from '../../state/controller'
import type { Chat, TimelineItem } from '../../types'
import { Counts, UndoTurn } from '../ChangesCard'
import { cx } from '../ui/cx'
import { PanelEmpty } from './PanelEmpty'
import { Shimmer } from '../ui/Shimmer'
import { copiesApi } from '../../features/copies/api'

type ChangesItem = Extract<TimelineItem, { kind: 'changes' }>
type ChangedTurn = { item: ChangesItem; prompt: string; turnNumber: number }

export function ChangesPanel() {
  const { selectedChat: chat, ui, state, setUi } = useController()
  const copy = ui.changesTurn?.startsWith('copy:')
  const timeline = copy ? undefined : chat?.timeline
  const { turns, note } = useMemo(() => changedTurns(timeline), [timeline])
  const openTurn = useCallback((id: string) => setUi({ changesTurn: id }), [setUi])
  if (copy && ui.changesTurn) return <CopyDiff copyId={ui.changesTurn.slice('copy:'.length)} />
  if (!chat) {
    return <PanelEmpty icon={FileDiff} heading="No task open" body="Open a task to see the files it changed." />
  }
  if (turns.length === 0) {
    return <PanelEmpty icon={FileDiff} heading="No changes yet" body={note ?? 'Files this task changes show up here, with a save point to undo each turn.'} />
  }
  const focus = ui.changesTurn ? turns.find(({ item }) => item.id === ui.changesTurn) : undefined
  return focus ? <TurnDiff chat={chat} turn={focus.item} turnNumber={focus.turnNumber} /> : <TurnList turns={turns} codex={state.settings.appearance.layout === 'codex'} onOpen={openTurn} />
}

function changedTurns(timeline: readonly TimelineItem[] = []): { turns: ChangedTurn[]; note?: string } {
  let prompt = ''
  let note: string | undefined
  const turns: ChangedTurn[] = []
  for (const item of timeline) {
    if (item.kind === 'user') prompt = item.text
    if (item.kind !== 'changes') continue
    if (item.note && !note) note = item.note
    if (item.files.length > 0) turns.push({ item, prompt, turnNumber: turns.length + 1 })
  }
  return { turns, ...(note ? { note } : {}) }
}

const TurnList = memo(function TurnList({ turns, codex, onOpen }: { turns: ChangedTurn[]; codex: boolean; onOpen: (id: string) => void }) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = [...turns].reverse().filter(({ item, prompt }) => !q || prompt.toLowerCase().includes(q) || item.files.some((file) => file.path.toLowerCase().includes(q)))
  const all = turns.filter(({ item }) => !item.undone).map(({ item }) => changesTotals(item))
    .reduce((a, b) => ({ adds: a.adds + b.adds, dels: a.dels + b.dels }), { adds: 0, dels: 0 })
  return (
    <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[12px] py-[12px]" data-changes-list data-area-surface={codex || undefined}>
      {codex && (
        <label className="area-search mb-[14px]">
          <Search size={16} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search changes" placeholder="Search changes" />
        </label>
      )}
      <div className="mb-[10px] flex items-center justify-between px-[4px] text-[13px] text-fg3">
        <span>
          {turns.length} {turns.length === 1 ? 'turn' : 'turns'} changed files
        </span>
        <Counts adds={all.adds} dels={all.dels} className="text-[12.5px]" />
      </div>
      <div className="flex flex-col gap-[8px]">
        {shown.map(({ item: t, prompt, turnNumber }) => {
          const tot = changesTotals(t)
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => onOpen(t.id)}
              className={cx(
                'overflow-hidden rounded-[8px] text-left',
                codex ? '' : 'border border-line bg-raised'
              )}
            >
              <div className={cx("flex min-h-[38px] items-center gap-[10px] px-[12px]", !codex && "border-b border-line")}>
                <span data-area-row-title className="flex-1 break-words py-[4px] text-[13px] text-fg">
                  Turn {turnNumber}
                  <span className="ml-[8px] text-fg3">{prompt.length > 40 ? `${prompt.slice(0, 39)}…` : prompt}</span>
                </span>
                {t.undone ? <span className="text-[12.5px] text-fg3">Undone</span> : <Counts adds={tot.adds} dels={tot.dels} className="text-[12.5px]" />}
              </div>
              <div className="py-[4px]">
                {t.files.slice(0, 6).map((f) => (
                  <div key={f.path} className="flex h-[26px] items-center gap-[10px] px-[12px] text-[12.5px]">
                    <span className={cx('min-w-0 flex-1 truncate', t.undone ? 'text-fg4 line-through' : 'text-fg2')}>{f.name}</span>
                    {f.binary ? <span className="text-fg4">binary</span> : <Counts adds={f.adds} dels={f.dels} />}
                  </div>
                ))}
                {fileCount(t) > 6 && <div className="px-[12px] pb-[4px] text-[12.5px] text-fg3">and {fileCount(t) - 6} more</div>}
              </div>
            </button>
          )
        })}
        {shown.length === 0 && <p className="px-[12px] py-[18px] text-[14px] text-fg3">No matching changes</p>}
      </div>
    </div>
  )
})

function TurnDiff({ chat, turn, turnNumber }: { chat: Chat; turn: ChangesItem; turnNumber: number }) {
  const { setUi, host, dirOf } = useController()
  const [files, setFiles] = useState<DiffFile[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const dir = dirOf(chat)
  const chatId = chat.id

  // `turn` is a new object only when this turn's own record changes (finished, undone), not per streamed event.
  useEffect(() => {
    let live = true
    setFiles(null)
    setError(null)
    if (!dir || !host.turnDiff) {
      setError('The diff is not available here.')
      return
    }
    host
      .turnDiff(dir, chatId, turn.id)
      .then((d) => live && setFiles(parseDiff(d)))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Could not read the diff.'))
    return () => {
      live = false
    }
  }, [dir, chatId, turn, host])

  const tot = changesTotals(turn)
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-changes-diff={turn.id}>
      <div className="flex h-[38px] shrink-0 items-center gap-[8px] border-b border-line px-[8px]">
        <button
          type="button"
          aria-label="All changes"
          onClick={() => setUi({ changesTurn: null })}
          className="flex h-[26px] items-center gap-[6px] rounded-[6px] px-[6px] text-[13px] text-fg2 hover:text-fg"
        >
          <ArrowLeft size={15} strokeWidth={1.5} />
          All changes
        </button>
        <span className="flex-1 truncate text-right text-[13px] text-fg3">
          Turn {turnNumber} · {fileCount(turn)} {fileCount(turn) === 1 ? 'file' : 'files'}
        </span>
        {turn.undone ? <span className="pr-[6px] text-[12.5px] text-fg3">Undone</span> : <Counts adds={tot.adds} dels={tot.dels} className="pr-[6px] text-[12.5px]" />}
        <UndoTurn chat={chat} item={turn} />
      </div>
      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[10px] py-[10px]">
        {error ? (
          <div className="px-[6px] py-[8px] text-[13px] text-fg3">{error}</div>
        ) : !files ? (
          <div className="px-[6px] py-[8px] text-[13px]">
            <Shimmer text="Loading the diff" />
          </div>
        ) : files.length === 0 ? (
          <div className="px-[6px] py-[8px] text-[13px] text-fg3">No differences.</div>
        ) : (
          <div className="flex flex-col gap-[10px]">
            {files.map((f) => (
              <FileDiffView key={f.path} file={f} name={turn.files.find((x) => x.path === f.path)?.name ?? f.path} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** A diff this long draws its first lines until the user asks for the rest (each line is several elements). */
const DIFF_KEEP_LINES = 400

function FileDiffView({ file, name }: { file: DiffFile; name: string }) {
  const [open, setOpen] = useState(true)
  const [all, setAll] = useState(false)
  const total = file.hunks.reduce((n, h) => n + h.lines.length, 0)
  const capped = !all && total > DIFF_KEEP_LINES
  return (
    <div className="overflow-hidden rounded-[8px] border border-line bg-raised" data-diff-file={file.path}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex h-[34px] w-full items-center gap-[8px] rounded-[7px] px-[10px] text-left"
      >
        <ChevronDown size={14} strokeWidth={1.6} className={cx('shrink-0 text-fg3 transition-transform duration-200', !open && '-rotate-90')} />
        <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{name}</span>
        {file.status !== 'modified' && <span className="text-[12px] text-fg4">{file.status === 'added' ? 'new' : 'deleted'}</span>}
        <Counts adds={file.adds} dels={file.dels} className="text-[12px]" />
      </button>
      {open && (
        <div className="selectable overflow-x-auto border-t border-line bg-app font-mono text-[12px] leading-[20px]">
          {file.binary ? (
            <div className="px-[12px] py-[6px] text-fg3">Binary file changed</div>
          ) : (
            <DiffLines hunks={capped ? firstDiffLines(file.hunks, DIFF_KEEP_LINES) : file.hunks} />
          )}
          {capped && <ShowAllLines lines={total} onClick={() => setAll(true)} />}
        </div>
      )}
    </div>
  )
}

/** Everything "Bring changes back" would bring (Review on the Own-copy strip). */
function CopyDiff({ copyId }: { copyId: string }) {
  const { setUi } = useController()
  const [files, setFiles] = useState<DiffFile[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setFiles(null)
    setError(null)
    const api = copiesApi()
    if (!api) {
      setError('The diff is not available here.')
      return
    }
    api
      .diff(copyId)
      .then((d) => live && setFiles(parseDiff(d)))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') : 'Could not read the diff.'))
    return () => {
      live = false
    }
  }, [copyId])
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-copy-diff={copyId}>
      <div className="flex h-[38px] shrink-0 items-center gap-[8px] border-b border-line px-[8px]">
        <button
          type="button"
          aria-label="All changes"
          onClick={() => setUi({ changesTurn: null })}
          className="flex h-[26px] items-center gap-[6px] rounded-[6px] px-[6px] text-[13px] text-fg2 hover:text-fg"
        >
          <ArrowLeft size={15} strokeWidth={1.5} />
          All changes
        </button>
        <span className="flex-1 truncate pr-[6px] text-right text-[13px] text-fg3">Everything in this copy</span>
      </div>
      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[10px] py-[10px]">
        {error ? (
          <div className="px-[6px] py-[8px] text-[13px] text-fg3">{error}</div>
        ) : !files ? (
          <div className="px-[6px] py-[8px] text-[13px]">
            <Shimmer text="Loading the diff" />
          </div>
        ) : files.length === 0 ? (
          <div className="px-[6px] py-[8px] text-[13px] text-fg3">No differences.</div>
        ) : (
          <div className="flex flex-col gap-[10px]">
            {files.map((f) => (
              <FileDiffView key={f.path} file={f} name={f.path} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
