/**
 * Settings > Appearance on the page: theme mode (dark / light / follow the
 * Mac), theme colors, conversation font, content width and reduce motion become
 * attributes + variables on <html>; theme.css and styles.css do the rest.
 */
import { useEffect, useLayoutEffect, useState } from 'react'
import { CONTENT_WIDTH, type HelmSettings, type ThemeMode } from '@shared/settings'
import { COLORWAYS } from '@shared/colorways'
import { workspaceLook } from './workspace-look'

/** 'system' follows the Mac (main sets nativeTheme.themeSource, so prefers-color-scheme is the Mac's). */
export function resolveTheme(mode: ThemeMode, systemDark: boolean): 'dark' | 'light' {
  return mode === 'system' ? (systemDark ? 'dark' : 'light') : mode
}

export function useSystemDark(): boolean {
  const q = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined
  const [dark, setDark] = useState(q ? q.matches : true)
  useEffect(() => {
    if (!q) return
    const on = () => setDark(q.matches)
    q.addEventListener('change', on)
    return () => q.removeEventListener('change', on)
  }, [q])
  return dark
}

/** Puts a new look on the page at once: nothing fades while it changes (styles.css), and the fades are back a moment later. */
export function changeAtOnce(paint: (root: HTMLElement) => void): () => void {
  const root = document.documentElement
  root.dataset.themeSwitching = ''
  paint(root)
  // The new look is worked out here, still without fades.
  void root.offsetWidth
  const t = setTimeout(() => delete root.dataset.themeSwitching, 100)
  return () => clearTimeout(t)
}

export function useAppearance(a: HelmSettings['appearance']): 'dark' | 'light' {
  const theme = resolveTheme(a.theme, useSystemDark())
  useLayoutEffect(() => changeAtOnce((root) => {
    root.dataset.theme = theme
    root.dataset.chatFont = a.chatFont
    root.dataset.fileIcons = a.fileIcons
    root.dataset.layout = a.layout
    // Both the window material and the renderer draw from this colorway.
    root.dataset.colorway = a.colorway
    for (const [name, value] of Object.entries(COLORWAYS[a.colorway][theme])) root.style.setProperty(`--way-${name}`, value)
    // The sections layout (no rail) and, on top of it, the Helm outline skin (outline.css).
    if (a.layout === 'codex' && a.look !== 'standard') root.dataset.shell = 'sections'
    else delete root.dataset.shell
    if (a.look === 'helm-outline' && a.layout === 'codex') root.dataset.identity = 'outline'
    else delete root.dataset.identity
    root.toggleAttribute('data-workspace-look', workspaceLook(a))
    root.dataset.contentWidth = a.contentWidth
    if (a.reduceMotion) root.dataset.motion = 'reduce'
    else delete root.dataset.motion
    const w = CONTENT_WIDTH[a.contentWidth]
    root.style.setProperty('--column-max', w === null ? '100%' : `${w}px`)
  }), [theme, a.colorway, a.chatFont, a.fileIcons, a.reduceMotion, a.contentWidth, a.layout, a.look])
  return theme
}
