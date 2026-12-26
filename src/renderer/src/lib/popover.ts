import { createContext, useContext, useLayoutEffect, useRef, type RefObject } from 'react'
import { NAVIGATE_EVENT } from './keys'

type PopoverRef = RefObject<HTMLElement | null>

// React context carries ownership through portals. Sibling menus can then dismiss one
// another without an inside click dismissing the parent of the submenu it belongs to.
export const PopoverParent = createContext<PopoverRef | null>(null)
const parents = new WeakMap<HTMLElement, PopoverRef>()
const escapeStack = new Set<() => void>()

/** Escape dismisses the active popover before the app interprets it as Back. */
export function dismissActivePopover(): boolean {
  const dismiss = [...escapeStack].at(-1)
  dismiss?.()
  return !!dismiss
}

function escapeKey(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !event.defaultPrevented && dismissActivePopover()) {
    event.preventDefault()
    event.stopPropagation()
  }
}

/** A sheet that Escape closes before the app reads the key as Back. It has no outside-click rule of its own. */
export function useEscapeLayer(open: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useLayoutEffect(() => {
    if (!open) return
    const dismiss = () => closeRef.current()
    escapeStack.add(dismiss)
    return () => { escapeStack.delete(dismiss) }
  }, [open])
}

/**
 * A panel drawn in its own portal beside a popover (the model picker's side card): a click in it
 * counts as a click inside that popover, so it never dismisses it.
 */
export function usePopoverChild(open: boolean, panel: PopoverRef): void {
  const parent = useContext(PopoverParent)
  useLayoutEffect(() => {
    const element = panel.current
    if (!open || !element || !parent) return
    parents.set(element, parent)
    return () => { parents.delete(element) }
  }, [open, panel, parent])
}

export function usePopoverDismiss(open: boolean, panel: PopoverRef, trigger: PopoverRef, onClose: () => void, ignoreTrigger = true): void {
  const parent = useContext(PopoverParent)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useLayoutEffect(() => {
    const element = panel.current
    if (!open || !element) return
    if (parent) parents.set(element, parent)
    const dismiss = () => closeRef.current()
    const escape = () => {
      dismiss()
      trigger.current?.focus({ preventScroll: true })
    }
    const pointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element) || (ignoreTrigger && trigger.current?.contains(target))) return
      for (let node = target.closest<HTMLElement>('[data-popover]'); node; node = parents.get(node)?.current ?? null) {
        if (node === element) return
      }
      dismiss()
    }
    if (!escapeStack.size) document.addEventListener('keydown', escapeKey)
    escapeStack.add(escape)
    window.addEventListener('pointerdown', pointerDown, true)
    // Signing in or fetching a key happens in the browser: that popover waits for the user to come back.
    const blur = () => { if (!element.querySelector('[data-popover-waits]')) dismiss() }
    window.addEventListener('blur', blur)
    window.addEventListener(NAVIGATE_EVENT, dismiss)
    return () => {
      escapeStack.delete(escape)
      if (!escapeStack.size) document.removeEventListener('keydown', escapeKey)
      parents.delete(element)
      window.removeEventListener('pointerdown', pointerDown, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener(NAVIGATE_EVENT, dismiss)
    }
  }, [open, panel, trigger, parent, ignoreTrigger])
}
