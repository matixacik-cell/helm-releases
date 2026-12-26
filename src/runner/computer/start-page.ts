/** The Dot's private start page, shared by its Chromium extension and browser-only mode. */
import { blobColor, botShapeId } from '@shared/blob'
import { capeSvg } from '@shared/cape'

export interface StartLook {
  color?: string
  body?: string
}

export interface StartSite {
  url: string
  title: string
}

export interface StartInfo {
  name: string
  look?: StartLook
  recent: StartSite[]
}

/** The binding the start page's box calls (computer.ts). */
export const START_BINDING = 'helmGo'
/** Public extension key gives every private Chromium profile the same start-page URL. */
const START_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAywy2o5XVR0BEyF/cSqgndZzhk7YVIgz2l85IBhUg1JkW9/7G1/qxbHRivKfTEVADeor/T9e8t00866N5wop7dsChZtlPIwmPe2wKNR9ePFNp7H0lwQxj4tpwfI3kRusL2io/cmJYxFXirMCmmkCv/py/SB/xZE82VdIdtU68FtvVlTxgofEjU6ooeDLfmF06IlijqioC4Dll/67BST99lOutjmIT181o1/Ql53JajwWr39V7CiCO8dp7FPJDBdcZ/Zi/9zBV2BL1c0l2ueRjHRmGpQDkRhwdqTtMMM2HeWeJ8Lv8uLQuO7gc0IZ6WEFRYeiun4i8WnyxXXMAKs59ZQIDAQAB'
export const NATIVE_NEW_TAB = 'chrome://newtab/'
export const DESKTOP_START_URL = 'chrome-extension://nbeckonommneojafdkagaijmlbjgmejd/home.html'
export const START_MANIFEST = JSON.stringify({
  manifest_version: 3,
  name: 'Tinihero Start',
  version: '1.0',
  key: START_KEY,
  chrome_url_overrides: { newtab: 'home.html' }
})
export const START_SCRIPT = `
document.getElementById('go').addEventListener('submit', (event) => {
  event.preventDefault()
  const value = document.getElementById('q').value.trim()
  if (!value) return
  if (typeof window.${START_BINDING} === 'function') {
    window.${START_BINDING}(value)
    return
  }
  const address = value.match(/^https?:\\/\\//i) ? value : value.match(/^[^\\s/]+\\.[^\\s/]+/) ? 'https://' + value : ''
  location.href = address || 'https://www.google.com/search?q=' + encodeURIComponent(value)
})`
/** Sites kept for the start page. */
export const RECENT_MAX = 6

export const escapeMarkup = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** The Hero at rest, as an SVG (the same figure the app draws). */
export function botSvg(look: StartLook | undefined, size: number): string {
  return capeSvg(blobColor(look?.color), botShapeId(look?.body), size)
}

/** "github.com" for a site's row. */
export function siteHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** A site worth listing: a real web page (not the start page, not a browser page). */
export function keepSite(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

/** Newest first, one per address, at most RECENT_MAX. */
export function addRecent(list: readonly StartSite[], site: StartSite): StartSite[] {
  if (!keepSite(site.url)) return [...list]
  const key = site.url.replace(/#.*$/, '')
  return [{ url: key, title: site.title }, ...list.filter((s) => s.url !== key)].slice(0, RECENT_MAX)
}

export function startPageHtml(s: StartInfo, extension = false): string {
  const rows = s.recent
    .filter((site) => keepSite(site.url))
    .slice(0, RECENT_MAX)
    .map((r) => {
      const host = siteHost(r.url)
      const title = r.title && r.title !== r.url ? r.title : host
      let icon = ''
      try {
        icon = `<img src="${escapeMarkup(new URL('/favicon.ico', r.url).href)}" alt="" onerror="this.remove()">`
      } catch {
        // no icon: the letter stays
      }
      return `<a class="site" href="${escapeMarkup(r.url)}"><span class="mark">${escapeMarkup(host.slice(0, 1).toUpperCase())}${icon}</span><span class="text"><span class="t">${escapeMarkup(title)}</span><span class="h">${escapeMarkup(host)}</span></span></a>`
    })
    .join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeMarkup(s.name)}</title>
<meta name="color-scheme" content="dark"><meta name="referrer" content="no-referrer">
<style>
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:#161616;color:#ededed;font:15px/1.4 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
main{min-height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:48px 24px;gap:0}
.bot{margin-bottom:18px}
h1{margin:0;font-size:30px;font-weight:650;letter-spacing:-.01em}
.sub{margin:6px 0 26px;color:#9a9a9a;font-size:16px}
form{width:min(560px,100%);display:flex;align-items:center;gap:10px;height:52px;padding:0 8px 0 18px;border-radius:26px;background:#232323;border:1px solid #333}
form:focus-within{border-color:#4a6ee0}
input{flex:1;min-width:0;height:100%;border:0;outline:0;background:transparent;color:#ededed;font:inherit;font-size:16px}
input::placeholder{color:#8a8a8a}
button{height:38px;padding:0 16px;border:0;border-radius:19px;background:#3b6fe6;color:#fff;font:inherit;font-weight:600;cursor:pointer}
.recent{width:min(560px,100%);margin-top:30px}
.label{color:#8a8a8a;font-size:13px;margin:0 0 8px 6px}
.list{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.site{display:flex;align-items:center;gap:12px;padding:10px 12px;border-radius:14px;color:inherit;text-decoration:none;background:#1e1e1e}
.site:hover{background:#262626}
.mark{position:relative;flex:none;width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:#2e2e2e;color:#cfcfcf;font-weight:650;overflow:hidden}
.mark img{position:absolute;inset:7px;width:18px;height:18px;background:#2e2e2e}
.text{min-width:0;display:flex;flex-direction:column}
.t,.h{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.h{color:#8a8a8a;font-size:13px}
</style></head><body><main data-helm-start>
<div class="bot">${botSvg(s.look, 112)}</div>
<h1>${escapeMarkup(s.name)}</h1>
<p class="sub">Nothing open yet</p>
<form id="go" autocomplete="off"><input id="q" name="q" placeholder="Search or type a web address" aria-label="Search or type a web address" spellcheck="false" autocapitalize="off"><button type="submit">Go</button></form>
${rows ? `<section class="recent"><p class="label">Recent</p><div class="list">${rows}</div></section>` : ''}
</main>
${extension ? '<script src="home.js"></script>' : `<script>${START_SCRIPT}</script>`}</body></html>`
}
