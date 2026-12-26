import { REPLY_BLOCK_LIMIT, REPLY_PREVIEW_SCHEME, REPLY_PREVIEW_URL } from '@shared/reply-preview'
import { protocol, type Session, type WebContents, type WebFrameMain } from 'electron'

// A separate response gets its own CSP. srcdoc would inherit the app's script policy.
protocol.registerSchemesAsPrivileged([{ scheme: REPLY_PREVIEW_SCHEME, privileges: { standard: true, secure: true } }])

const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'media-src data:',
  "base-uri 'none'",
  "form-action 'none'",
  'sandbox allow-scripts'
].join('; ')

const preview = `<!doctype html><meta charset="utf-8">
<style>:root{color-scheme:light dark}body{margin:12px;font:15px system-ui;overflow-wrap:anywhere}</style>
<script>
(() => {
  const tell = parent.postMessage.bind(parent);
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport', 'fetchLater']) {
    Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false });
  }
  addEventListener('DOMContentLoaded', () => {
    const body = document.body;
    if (!body) return;
    const measure = () => tell({ kind: 'helm-reply-height', height: Math.ceil(body.getBoundingClientRect().height + 24) }, '*');
    new ResizeObserver(measure).observe(body);
    measure();
  }, { once: true });
})();
</script>`

function isPreview(url: string | undefined): boolean {
  return url === REPLY_PREVIEW_URL || url?.startsWith(REPLY_PREVIEW_URL + '?') === true
}

function inPreview(frame: WebFrameMain | null | undefined): boolean {
  for (let current = frame; current && current.parent; current = current.parent) {
    if (isPreview(current.url)) return true
  }
  return false
}

export function registerReplyPreview(session: Session): void {
  session.protocol.handle(REPLY_PREVIEW_SCHEME, (request) => {
    if (request.method !== 'GET' || !isPreview(request.url)) return new Response(null, { status: 404 })
    const encoded = new URL(request.url).searchParams.get('source') ?? ''
    if (encoded.length > REPLY_BLOCK_LIMIT * 4) return new Response(null, { status: 413 })
    const source = Buffer.from(encoded, 'base64url').toString('utf8')
    if (source.length > REPLY_BLOCK_LIMIT) return new Response(null, { status: 413 })
    return new Response(preview + source, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': policy,
        'X-DNS-Prefetch-Control': 'off',
        'Referrer-Policy': 'no-referrer'
      }
    })
  })
  // Defense in depth for requests from the preview and any document it embeds.
  session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    callback({ cancel: inPreview(details.frame) && !details.url.startsWith('data:') })
  })
}

export function guardReplyFrames(contents: WebContents): void {
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return
    if (!isPreview(event.url) || inPreview(event.frame) || inPreview(event.initiator)) event.preventDefault()
  })
}
