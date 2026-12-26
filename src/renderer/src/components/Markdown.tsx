/** Assistant text: markdown with copyable code blocks, source chips for web pages, blue local links. */
import { Children, createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy } from 'lucide-react'
import { isWebSource } from '../lib/sources'
import { SENTENCE_SETTLE_MS, shownBySentence, splitMarkdown } from '../lib/markdown-blocks'
import { fenceOpen, steadyMarkdown } from '../lib/steady-markdown'
import { longTextCut } from '../lib/long-text'
import { copyText } from '../lib/clipboard'
import { useRowState } from '../lib/row-memory'
import { WordReveal } from './ui/WordReveal'
import { ReplyBlock, isReplyBlockKind } from '../features/reply-blocks/Card'
import { ShowAllLines } from './ui/ShowAllLines'
import { SourceChip } from './SourceChip'
import { useChatLink } from './OpenLinkDialog'

export { copyText } from '../lib/clipboard'

const FinishedReply = createContext(true)
/** This answer was written while the user watched: nothing in it may shrink or be laid out again (steady text). */
const WrittenHere = createContext(false)
/** False while an answer that was already half written is drawn again (the user came back to the chat): its words just
* show. */
const NewWords = createContext(true)
/**
 * How a streaming answer shows: 'words' (Code chats: each new word fades in) or 'sentences'. Set around a chat by its
 * view.
 */
export const StreamStyle = createContext<'words' | 'sentences'>('words')

function AnswerFence({ code, lang }: { code: string; lang?: string }) {
  // Ready once its own fence closed, and it stays ready: turning into a chart later would push the words under it.
  const finished = useContext(FinishedReply)
  const [ready, setReady] = useState(finished)
  if (finished && !ready) setReady(true)
  const kind = lang?.toLowerCase()
  if (isReplyBlockKind(kind)) return <ReplyBlock kind={kind} source={code} ready={ready || finished} />
  return <CodeBlock code={code} {...(lang ? { lang } : {})} />
}

/** Find in chat landed in this answer: its huge code blocks open, so the match is really there. */
const RevealCode = createContext(false)

export function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [copied, setCopied] = useState(false)
  const [all, setAll] = useRowState(`code:${code.length}:${code.slice(0, 48)}`, false)
  const reveal = useContext(RevealCode)
  const written = useContext(WrittenHere)
  // Lines the user already saw arrive are not taken away again; the next time the chat opens, a long one is cut.
  const cut = useMemo(() => (written ? null : longTextCut(code)), [code, written])
  const capped = !!cut && !all && !reveal
  return (
    <div className="group/code overflow-hidden rounded-[8px] border border-line bg-raised">
      <div data-find-skip className="flex h-[32px] items-center justify-between border-b border-line pr-[6px] pl-[12px]">
        <span className="text-[12px] text-fg3">{lang || 'code'}</span>
        <button
          type="button"
          onClick={async () => {
            if (await copyText(code)) {
              setCopied(true)
              setTimeout(() => setCopied(false), 1400)
            }
          }}
          className="flex h-[22px] items-center gap-[5px] rounded-[5px] px-[7px] text-[12px] text-fg2 hover:text-fg"
          aria-label={copied ? 'Copied' : 'Copy code'}
        >
          {copied ? <Check size={12} strokeWidth={1.5} className="text-add" /> : <Copy size={12} strokeWidth={1.5} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="selectable overflow-x-auto px-[14px] py-[11px] font-mono text-[12.5px] leading-[1.6] text-fg">
        <code>{capped ? code.slice(0, cut.at) : code}</code>
      </pre>
      {capped && <ShowAllLines lines={cut.lines} onClick={() => setAll(true)} />}
    </div>
  )
}

/**
 * Words in a finished answer that a surrounding view wants drawn its own way (a dot chat: other
 * dots' names in their colour with their icon). Read at render, so cached answers follow it too.
 */
export const InlineWords = createContext<((text: string, seen: Set<string> | null) => ReactNode) | null>(null)
/** One message's words drawn so far (a fresh set per message): a dot is marked only the first time a message names it. */
export const InlineWordsSeen = createContext<Set<string> | null>(null)
function Words({ text }: { text: string }) {
  const draw = useContext(InlineWords)
  const seen = useContext(InlineWordsSeen)
  return <>{draw ? draw(text, seen) : text}</>
}
const withWords = (children: ReactNode): ReactNode => Children.map(children, (child) => (typeof child === 'string' ? <Words text={child} /> : child))

function updateTableScroll(frame: HTMLDivElement) {
  const left = frame.scrollLeft > 1
  const right = frame.scrollWidth - frame.clientWidth - frame.scrollLeft > 1
  if (left || right) frame.dataset.tableScroll = left ? (right ? 'left right' : 'left') : 'right'
  else delete frame.dataset.tableScroll
}

function MarkdownTable({ children, ...props }: ComponentPropsWithoutRef<'table'>) {
  const dots = useContext(StreamStyle) === 'sentences'
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const frame = ref.current
    const table = frame?.firstElementChild
    if (!dots || !frame || !table) return
    const resize = new ResizeObserver(() => updateTableScroll(frame))
    resize.observe(frame)
    resize.observe(table)
    return () => {
      resize.disconnect()
      delete frame.dataset.tableScroll
    }
  }, [dots])
  const frame = (
    <div ref={ref} className="md-table" role="region" aria-label="Table" tabIndex={0} data-md-table
      onScroll={dots ? (event) => updateTableScroll(event.currentTarget) : undefined}>
      {/* toArray keeps the head's key when the first row arrives: a lone child and a list are different to React. */}
      <table {...props}>{Children.toArray(children)}</table>
    </div>
  )
  return dots ? <div className="md-table-frame">{frame}</div> : frame
}

const components: Components = {
  p: ({ node: _node, children, ...props }) => <p {...props} dir="auto">{withWords(children)}</p>,
  h1: ({ node: _node, ...props }) => <h1 {...props} dir="auto" />,
  h2: ({ node: _node, ...props }) => <h2 {...props} dir="auto" />,
  h3: ({ node: _node, ...props }) => <h3 {...props} dir="auto" />,
  h4: ({ node: _node, ...props }) => <h4 {...props} dir="auto" />,
  h5: ({ node: _node, ...props }) => <h5 {...props} dir="auto" />,
  h6: ({ node: _node, ...props }) => <h6 {...props} dir="auto" />,
  ul: ({ node: _node, ...props }) => <ul {...props} dir="auto" />,
  ol: ({ node: _node, ...props }) => <ol {...props} dir="auto" />,
  li: ({ node: _node, children, ...props }) => <li {...props} dir="auto" tabIndex={props.id ? -1 : undefined}>{withWords(children)}</li>,
  th: ({ node: _node, ...props }) => <th {...props} dir="auto" />,
  td: ({ node: _node, ...props }) => <td {...props} dir="auto" />,
  table({ node: _node, ...props }) {
    return <MarkdownTable {...props} />
  },
  pre({ children }) {
    const codeEl = children as ReactElement<{ className?: string; children?: ReactNode }>
    const raw = codeEl?.props?.children
    const code = (Array.isArray(raw) ? raw.join('') : String(raw ?? '')).replace(/\n$/, '')
    const lang = /language-([\w+-]+)/.exec(codeEl?.props?.className ?? '')?.[1]
    return <AnswerFence code={code} {...(lang ? { lang } : {})} />
  },
  a({ node: _node, href, children, ...props }) {
    if (href?.startsWith('#user-content-fn')) {
      return (
        <a
          {...props}
          href={href}
          onClick={(event) => {
            event.preventDefault()
            const root = event.currentTarget.closest('.md')
            const target = Array.from(root?.querySelectorAll<HTMLElement>('[id]') ?? []).find((item) => item.id === href.slice(1))
            target?.focus({ preventScroll: true })
            target?.scrollIntoView({ block: 'nearest' })
          }}
        >
          {children}
        </a>
      )
    }
    // Web pages are source chips (site icon + a few words); local servers and anchors stay plain links.
    if (isWebSource(href)) {
      return (
        <SourceChip href={href} inline>
          {children}
        </SourceChip>
      )
    }
    return <ChatLink href={href}>{children}</ChatLink>
  }
}

function revealChildren(children: ReactNode): ReactNode {
  return Children.map(children, (child) => typeof child === 'string' ? <StyledReveal text={child} /> : child)
}

function StyledReveal({ text }: { text: string }) {
  // Sentences land whole (Dots): nothing fades word by word, so the view's own words (a dot's mention chips) draw now.
  const words = useContext(StreamStyle) === 'words'
  const animate = useContext(NewWords)
  return words ? <WordReveal text={text} animate={animate} /> : <Words text={text} />
}

/** Letters a column is as wide as: its header's, within reason. An empty first header usually names the rows. */
const COLUMN_MIN = 8
const COLUMN_MAX = 22
const textOf = (node: TreeNode): string => node.value ?? (node.children ?? []).map(textOf).join('')
interface TreeNode { type: string; tagName?: string; value?: string; children?: TreeNode[]; spread?: boolean }
const rowsOf = (node: TreeNode): TreeNode[] => (node.tagName === 'tr' ? [node] : (node.children ?? []).flatMap(rowsOf))

/**
 * A table that is still being written: its columns are fixed by the header, so a new row only adds a row (the
 * browser's own way measures every cell again and moves all of them).
 */
function SteadyTable({ node, children, ...props }: ComponentPropsWithoutRef<'table'> & { node?: unknown }) {
  const dots = useContext(StreamStyle) === 'sentences'
  // A dot's table already has fixed columns of its own (styles.css).
  if (dots || !node) return <MarkdownTable {...props}>{children}</MarkdownTable>
  const cells = (rowsOf(node as TreeNode)[0]?.children ?? []).filter((cell) => cell.type === 'element')
  const widths = cells.map((cell, i) => {
    const letters = textOf(cell).trim().length
    return Math.min(COLUMN_MAX, Math.max(COLUMN_MIN, letters || (i === 0 ? COLUMN_MAX / 2 : 0)))
  })
  const all = widths.reduce((sum, n) => sum + n, 0) || 1
  return (
    <MarkdownTable {...props} style={{ tableLayout: 'fixed', width: '100%', minWidth: `${all}ch` }}>
      <colgroup>{widths.map((n, i) => <col key={i} style={{ width: `${((n / all) * 100).toFixed(2)}%` }} />)}</colgroup>
      {Children.toArray(children)}
    </MarkdownTable>
  )
}

/** A list is drawn the same before and after a blank line between its items shows up (react would rebuild every item). */
function sameLists() {
  const walk = (node: TreeNode): void => {
    if (node.type === 'list' || node.type === 'listItem') node.spread = true
    node.children?.forEach(walk)
  }
  return walk
}

const liveComponents: Components = {
  ...components,
  table: SteadyTable,
  p: ({ children, node: _node, ...props }) => <p {...props} dir="auto">{revealChildren(children)}</p>,
  li: ({ children, node: _node, ...props }) => <li {...props} dir="auto" tabIndex={props.id ? -1 : undefined}>{revealChildren(children)}</li>,
  strong: ({ children, node: _node, ...props }) => <strong {...props}>{revealChildren(children)}</strong>,
  em: ({ children, node: _node, ...props }) => <em {...props}>{revealChildren(children)}</em>,
  h1: ({ children, node: _node, ...props }) => <h1 {...props} dir="auto">{revealChildren(children)}</h1>,
  h2: ({ children, node: _node, ...props }) => <h2 {...props} dir="auto">{revealChildren(children)}</h2>,
  h3: ({ children, node: _node, ...props }) => <h3 {...props} dir="auto">{revealChildren(children)}</h3>
}

/** Local dev-server links open in Helm's Browser panel; the rest in the user's normal browser, after "Open link?". */
function ChatLink({ href, children }: { href: string | undefined; children?: ReactNode }) {
  const link = useChatLink(href)
  return (
    <a href={href} {...link} draggable={false}>
      {children}
    </a>
  )
}

const PLUGINS = [remarkGfm]

/**
 * Parsed answers, by their text (finished answers only: a streaming one changes
 * every chunk). Opening a chat again, or a chat whose answers were seen before,
 * skips the markdown parse, which is most of what a long chat costs to draw.
 * The cached value is the rendered element tree; React reuses it as is.
 */
const parsed = new Map<string, ReactElement>()
const PARSED_MAX = 600
/** Bounded by size too: a few giant answers must not hold on to hundreds of megabytes. */
const PARSED_MAX_CHARS = 8 * 1024 * 1024
let parsedChars = 0
function keepParsed(text: string, tree: ReactElement): void {
  if (text.length > PARSED_MAX_CHARS / 4) return
  parsed.set(text, tree)
  parsedChars += text.length
  while (parsed.size > PARSED_MAX || parsedChars > PARSED_MAX_CHARS) {
    const oldest = parsed.keys().next().value as string
    parsed.delete(oldest)
    parsedChars -= oldest.length
  }
}

export function renderMarkdown(text: string, cache = true): ReactElement {
  if (cache) {
    const hit = parsed.get(text)
    if (hit) {
      parsed.delete(text)
      parsed.set(text, hit)
      return hit
    }
  }
  // react-markdown's `Markdown` is a plain synchronous function (no hooks), so its tree can be kept.
  const tree = ReactMarkdown({ children: text, remarkPlugins: PLUGINS, components })
  if (cache) keepParsed(text, tree)
  return tree
}

/** Parse these finished answers while Helm is idle, so the first open of a recent chat skips the parse too. Returns a cancel. */
export function parseWhenIdle(texts: readonly string[]): () => void {
  const idle = window.requestIdleCallback ?? ((fn: IdleRequestCallback) => window.setTimeout(() => fn({ didTimeout: true, timeRemaining: () => 0 }), 16))
  const stop = window.cancelIdleCallback ?? window.clearTimeout
  let next = 0
  let handle = 0
  const step = (deadline: IdleDeadline): void => {
    do renderMarkdown(texts[next++]!)
    while (next < texts.length && deadline.timeRemaining() > 4)
    if (next < texts.length) handle = idle(step, { timeout: 2000 })
  }
  if (texts.length) handle = idle(step, { timeout: 2000 })
  return () => stop(handle)
}

const LIVE_PLUGINS = [remarkGfm, sameLists]

/** One finished block of a streaming answer: parsed once, while its text stays the same. */
const StreamBlock = memo(function StreamBlock({ text }: { text: string }) {
  const closed = useMemo(() => !fenceOpen(text), [text])
  const finished = useContext(FinishedReply)
  return (
    <FinishedReply.Provider value={finished || closed}>
      <ReactMarkdown remarkPlugins={LIVE_PLUGINS} components={liveComponents}>{text}</ReactMarkdown>
    </FinishedReply.Provider>
  )
})

/** An answer longer than this when it is first drawn was being written before the user looked (a first piece is far
* shorter). */
const HALF_WRITTEN_CHARS = 400

/**
 * `cache`: the text is final (a finished answer, a saved page), so its parse can be kept.
 * `continues`: this is a later part of a very long answer, spaced as if it were one piece.
 */
export const Markdown = memo(function Markdown({ text, cache = false, continues = false, reveal = false }: { text: string; cache?: boolean; continues?: boolean; reveal?: boolean }) {
  // An answer that streamed here stays in blocks when it finishes: nothing is parsed or rebuilt at the end.
  const streamed = useRef(!cache).current
  const [newWords, setNewWords] = useState(cache || text.length <= HALF_WRITTEN_CHARS)
  useEffect(() => setNewWords(true), [])
  const style = useContext(StreamStyle)
  // A dot's answer that stands still SENTENCE_SETTLE_MS shows its last sentence too (one timer, while streaming).
  const [settled, setSettled] = useState<string | null>(null)
  const sentences = !cache && style === 'sentences'
  useEffect(() => {
    if (!sentences) return
    const t = window.setTimeout(() => setSettled(text), SENTENCE_SETTLE_MS)
    return () => window.clearTimeout(t)
  }, [sentences, text])
  const shown = useRef('')
  let received = text
  if (sentences) {
    received = shownBySentence(text, settled === text)
    // A sentence already shown stays, also when what follows it on its line has to wait.
    if (received.length < shown.current.length && text.startsWith(shown.current)) received = shown.current
  }
  useLayoutEffect(() => {
    shown.current = received
  })
  const visible = useMemo(() => (streamed ? steadyMarkdown(received, cache, style === 'words') : text), [streamed, received, cache, style, text])
  return (
    <RevealCode.Provider value={reveal}>
      <FinishedReply.Provider value={cache}>
        <div className="md selectable" data-find-text {...(continues ? { 'data-continues': '' } : {})}>
          {streamed ? (
            <WrittenHere.Provider value>
              <NewWords.Provider value={newWords}>
                {splitMarkdown(visible, true).map((block, i) => <StreamBlock key={i} text={block} />)}
              </NewWords.Provider>
            </WrittenHere.Provider>
          ) : renderMarkdown(visible, cache)}
        </div>
      </FinishedReply.Provider>
    </RevealCode.Provider>
  )
})
