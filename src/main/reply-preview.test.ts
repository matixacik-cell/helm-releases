import type { Session, WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { REPLY_BLOCK_LIMIT } from '@shared/reply-preview'

vi.mock('electron', () => ({ protocol: { registerSchemesAsPrivileged: vi.fn() } }))

import { guardReplyFrames, registerReplyPreview } from './reply-preview'

const url = 'helm-preview://reply/view'
const parent = { url: 'file:///helm/index.html', parent: null }
const frame = { url, parent }
const child = { url: 'about:blank', parent: frame }

describe('HTML reply frame', () => {
  it('only serves the sandbox document and gives it an offline policy', async () => {
    const handle = vi.fn()
    const onBeforeRequest = vi.fn()
    registerReplyPreview({ protocol: { handle }, webRequest: { onBeforeRequest } } as unknown as Session)

    const serve = handle.mock.calls[0]?.[1]
    const source = '<p>Offline preview 東京</p>'
    const response = await serve(new Request(url + '?source=' + Buffer.from(source).toString('base64url')))
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'none'")
    expect(response.headers.get('Content-Security-Policy')).toContain('sandbox allow-scripts')
    expect(response.headers.get('Content-Security-Policy')).not.toContain('allow-same-origin')
    expect(response.headers.get('X-DNS-Prefetch-Control')).toBe('off')
    expect(await response.text()).toContain(source)
    const large = Buffer.from('漢'.repeat(REPLY_BLOCK_LIMIT)).toString('base64url')
    expect((await serve(new Request(url + '?source=' + large))).status).toBe(200)
    const oversized = Buffer.from('a'.repeat(REPLY_BLOCK_LIMIT + 1)).toString('base64url')
    expect((await serve(new Request(url + '?source=' + oversized))).status).toBe(413)
    expect((await serve(new Request('helm-preview://reply/other'))).status).toBe(404)

    const request = onBeforeRequest.mock.calls[0]?.[1]
    const complete = vi.fn()
    request({ frame: child, url: 'https://example.test/icon.png' }, complete)
    expect(complete).toHaveBeenLastCalledWith({ cancel: true })
    request({ frame: parent, url: 'https://example.test/icon.png' }, complete)
    expect(complete).toHaveBeenLastCalledWith({ cancel: false })
  })

  it('allows the app to mount a preview and prevents subsequent frame navigation', () => {
    const on = vi.fn()
    guardReplyFrames({ on } as unknown as WebContents)
    const navigate = on.mock.calls[0]?.[1]
    const preventDefault = vi.fn()
    navigate({ url: url + '?source=hello', isMainFrame: false, frame: { url: 'about:blank', parent }, initiator: parent, preventDefault })
    expect(preventDefault).not.toHaveBeenCalled()
    navigate({ url: 'https://example.test/', isMainFrame: false, frame, initiator: frame, preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
  })
})
