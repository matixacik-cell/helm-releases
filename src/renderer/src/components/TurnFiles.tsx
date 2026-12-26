/**
 * What a turn made, under its answer: a few cards, and one quiet row for the rest (the rule is `turnResults` in
 * @shared/artifacts). Every place in a chat that shows files a turn made goes through here.
 */
import { ChevronDown } from 'lucide-react'
import type { MouseEvent, ReactNode } from 'react'
import { resultFiles, setTitle, type TurnResult, type TurnResults } from '@shared/artifacts'
import { usePictureOpener } from '../features/pictures/context'
import { pictureKey } from '../features/pictures/chat-pictures'
import { useRowState } from '../lib/row-memory'
import { ArtifactCard, ArtifactSetCard, fileSize, useArtifact, useArtifactSet } from './ArtifactCard'
import { cx } from './ui/cx'
import { FileGlyph } from './ui/FileGlyph'
import { ShowMore, useListLimit } from './ui/ListMore'

interface Place {
  chatId: string
  dir: string
}

export function TurnFiles({ chatId, dir, results, partial, id, className }: Place & {
  results: TurnResults
  /** The turn made more files than its saved list holds. */
  partial: boolean
  id: string
  className: string
}) {
  const { shown, more } = results
  // Only the biggest set can be the one the saved list cut short.
  const most = partial ? Math.max(...[...shown, ...more].map((result) => (result.kind === 'set' ? result.set.files.length : 0))) : 0
  const cut = (result: TurnResult) => partial && result.kind === 'set' && result.set.files.length === most
  return (
    <div className={cx('flex flex-col gap-[8px]', className)} data-turn-files={id}>
      {shown.map((result) =>
        result.kind === 'file' ? (
          <ArtifactCard key={result.key} chatId={chatId} dir={dir} file={result.file} />
        ) : (
          <ArtifactSetCard key={result.key} dir={dir} set={result.set} title={setTitle(result.set, cut(result))} />
        )
      )}
      {more.length > 0 && (
        <MoreFiles count={resultFiles(more)} noun="file" rows={more.length}>
          {(limit) => more.slice(0, limit).map((result) =>
            result.kind === 'file' ? <FileLine key={result.key} chatId={chatId} dir={dir} result={result} /> : <SetLine key={result.key} dir={dir} result={result} title={setTitle(result.set, cut(result))} />
          )}
        </MoreFiles>
      )}
    </div>
  )
}

/** "and 9 more files": opens the list right there, a page at a time. */
function MoreFiles({ count, noun, rows = count, children }: { count: number; noun: string; rows?: number; children: (limit: number) => ReactNode }) {
  const [open, setOpen] = useRowState('files:more', false)
  const list = useListLimit(rows)
  return (
    <div className="w-full max-w-[470px]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="mx-[10px] flex h-[26px] items-center gap-[4px] rounded-[6px] [--hover-inset:0_-6px] text-[12.5px] text-fg3 hover:text-fg"
        data-more-files={count}
      >
        and {count.toLocaleString('en-US')} more {count === 1 ? noun : `${noun}s`}
        <ChevronDown size={14} strokeWidth={1.6} className={cx('transition-transform duration-150 ease-[ease]', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className="mt-[2px]">
          {children(list.limit)}
          <div className="px-[4px]">
            <ShowMore hidden={list.hidden} onClick={list.more} label={`more ${noun}s`} />
          </div>
        </div>
      )}
    </div>
  )
}

function Line({ name, title, right, hint, onClick }: { name: string; title: string; right?: string | undefined; hint: string; onClick: (e: MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button type="button" onClick={onClick} title={hint} className="flex h-[32px] w-full items-center gap-[10px] rounded-[7px] px-[10px] text-left" data-more-file={name}>
      <FileGlyph name={name} />
      <span className="min-w-0 flex-1 truncate text-[13px] text-fg2">{title}</span>
      {right && <span className="shrink-0 text-[11.5px] text-fg3 tabular-nums">{right}</span>}
    </button>
  )
}

function FileLine({ chatId, dir, result }: Place & { result: Extract<TurnResult, { kind: 'file' }> }) {
  const { open } = useArtifact(chatId, dir, result.file)
  const { name, bytes } = result.file
  return <Line name={name} title={name} right={bytes === undefined ? undefined : fileSize(bytes)} hint={`Open ${name}`} onClick={() => void open()} />
}

function SetLine({ dir, result, title }: { dir: string; result: Extract<TurnResult, { kind: 'set' }>; title: string }) {
  const { open } = useArtifactSet(dir, result.set)
  return <Line name={result.set.files[0]!.name} title={title} hint="Open the folder" onClick={() => void open()} />
}

/** The pictures ChatGPT made in this turn after the first few. Each opens in the picture viewer. */
export function MorePictures({ pictures }: { pictures: readonly { id: string; path: string }[] }) {
  return (
    <MoreFiles count={pictures.length} noun="picture">
      {(limit) => pictures.slice(0, limit).map((picture) => <PictureLine key={picture.id} {...picture} />)}
    </MoreFiles>
  )
}

function PictureLine({ id, path }: { id: string; path: string }) {
  const open = usePictureOpener(pictureKey.generated(id))
  const name = path.split(/[/\\]/).pop() ?? path
  return <Line name={name} title={name} hint={`Open ${name}`} onClick={(e) => open?.(e)} />
}
