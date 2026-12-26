/**
 * "Open link?": every web link in a chat and its panels asks here first, with the
 * full real address (so the true target shows even when the link's words differ).
 * Local addresses Helm's own Browser panel takes skip it. Helm's fixed links in
 * Settings and Together do not come here.
 */
import { useCallback, useRef, type MouseEvent } from 'react'
import { useMaybeController } from '../state/controller'
import { askToOpenLink, closeLinkPopup, useLinkPopup } from '../lib/link-popup'
import { Dialog } from '../features/knowledge/Dialog'
import { Button } from './settings/ui'

export { askToOpenLink }

/** A drag that selected words ending on the link is not a click on it. A selection somewhere else does not count. */
function isSelecting(link: Element): boolean {
  const s = window.getSelection()
  return !!s && !s.isCollapsed && s.toString().length > 0 && s.containsNode(link, true)
}

/** Click, Cmd/Ctrl-click and middle click on a link in a chat. Nothing else may open it. */
export function useChatLink(href: string | undefined): { onClick: (e: MouseEvent) => void; onAuxClick: (e: MouseEvent) => void; onMouseDown: (e: MouseEvent) => void } {
  const ctl = useMaybeController()
  const openLink = ctl?.openLink
  const down = useRef<{ x: number; y: number } | null>(null)
  const onMouseDown = useCallback((e: MouseEvent) => {
    down.current = { x: e.clientX, y: e.clientY }
  }, [])
  const go = useCallback(
    (e: MouseEvent) => {
      e.preventDefault()
      // Pressed here and let go a few pixels away is a drag over the words, not a click.
      const from = down.current
      down.current = null
      if (isSelecting(e.currentTarget) || (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4)) return
      if (!openLink?.(href)) askToOpenLink(href)
    },
    [href, openLink]
  )
  const onAuxClick = useCallback(
    (e: MouseEvent) => {
      if (e.button === 1) go(e)
      else e.preventDefault()
    },
    [go]
  )
  return { onClick: go, onAuxClick, onMouseDown }
}

/** Mounted once, at the top of the app. */
export function OpenLinkDialog() {
  const ctl = useMaybeController()
  const href = useLinkPopup()
  if (!href) return null
  return (
    <Dialog title="Open link?" sub="It opens in your normal browser." onClose={closeLinkPopup} label="Open link?">
      <p className="selectable max-h-[120px] overflow-y-auto font-mono text-[12.5px] leading-[19px] text-fg [overflow-wrap:anywhere]" data-open-link-address>
        {href}
      </p>
      <div className="mt-[16px] flex justify-end gap-[8px]">
        <Button tone="ghost" onClick={closeLinkPopup} data-open-link-cancel>
          Cancel
        </Button>
        <Button
          tone="primary"
          autoFocus
          onClick={() => {
            closeLinkPopup()
            void ctl?.host.openExternal?.(href)?.catch(() => ctl.showToast('That link could not open.'))
          }}
          data-open-link-open
        >
          Open
        </Button>
      </div>
    </Dialog>
  )
}
