/**
 * Split view screenshots: split-two, split-three (one big + two stacked),
 * split-columns (three narrow columns: the compact composer), split-grid (4), split-drop
 * (a chat being dragged over a pane: the drop zone), split-drop-open (the dragged chat is already on screen).
 *   npm run shots -- split-two split-two--light ...
 */
import { localFakeBackend } from '../lib/backend'
import { CHAT_DRAG_TYPE, leaves } from '../lib/split-layout'
import { setDraggedChat } from '../state/chat-drag'
import { reconcilePanes, reducer, type Action, type AppState } from '../state/store'
import type { Scenario } from './index'

export const SPLIT_SCENARIOS = ['split-two', 'split-three', 'split-columns', 'split-grid', 'split-drop', 'split-drop-open', 'compacting', 'compacting-split'] as const

type Deps = { fullSidebar: (selected?: string | null, without?: string[]) => Promise<AppState> }

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Up from the first pane, so `focusFirst` puts the keyboard where the shot shows it. */
const focusFirst = (s: AppState): AppState => reducer(s, { type: 'split/focus', paneId: leaves(s.panes.root)[0]!.id })

export async function buildSplit(name: string, d: Deps): Promise<Scenario | null> {
  if (!(SPLIT_SCENARIOS as readonly string[]).includes(name)) return null
  const base = reconcilePanes(await d.fullSidebar('c_dark', []))
  const backend = localFakeBackend({})
  const apply = (...actions: Action[]) => focusFirst(actions.reduce(reducer, base))
  const right = (chatId: string): Action => ({ type: 'split/open', side: 'right', chatId })
  const down = (chatId: string): Action => ({ type: 'split/open', side: 'bottom', chatId })
  /** A chat mid-compress (the "Compacting…" label). */
  const compacting = (s: AppState, id: string): AppState => ({ ...s, chats: { ...s.chats, [id]: { ...s.chats[id]!, running: true, compacting: true } } })
  switch (name) {
    case 'compacting':
      return { backend, initialState: compacting(base, 'c_dark') }
    case 'compacting-split':
      return { backend, initialState: compacting(apply(right('c_csv'), right('c_hero')), 'c_dark') }
    case 'split-two':
      return { backend, initialState: apply(right('c_csv')) }
    case 'split-three':
      return { backend, initialState: apply(right('c_csv'), down('c_hero')) }
    case 'split-columns':
      return { backend, initialState: apply(right('c_csv'), right('c_hero')) }
    case 'split-grid':
      return { backend, initialState: apply(right('c_csv'), down('c_hero'), right('c_score')) }
    case 'split-drop':
    case 'split-drop-open':
      return {
        backend,
        initialState: apply(right('c_csv')),
        run: async () => {
          await wait(300)
          const area = document.querySelector<HTMLElement>('[data-chat-area]')
          if (!area) return
          const b = area.getBoundingClientRect()
          // split-drop-open: the left pane's own chat, so the preview must not promise a split.
          const dragged = name === 'split-drop-open' ? 'c_dark' : 'c_hero'
          setDraggedChat(name === 'split-drop-open' ? dragged : null)
          const dt = new DataTransfer()
          dt.setData(CHAT_DRAG_TYPE, dragged)
          // Over the right chat's lower half.
          area.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: b.left + b.width * 0.75, clientY: b.top + b.height * 0.9, dataTransfer: dt }))
          await wait(200)
        }
      }
    default:
      return null
  }
}
