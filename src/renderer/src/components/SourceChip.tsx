/**
 * Source chips: a web link in an answer is a small flat chip with
 * the site's icon (the GitHub mark for github.com) and a few words. Under the
 * answer a quiet "Sources" row repeats them. Icons come from main (the site's own
 * favicon as a data: URL); until one arrives, or when there is none, a globe.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Globe } from 'lucide-react'
import { useChatLink } from './OpenLinkDialog'
import { hostOf, sourceLabel, type Source } from '../lib/sources'
import { cx } from './ui/cx'

/** GitHub's mark (simple-icons, CC0). Shown only to name the site a link points to. */
const GITHUB_PATH =
  'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12'

const cache = new Map<string, Promise<string | null>>()

function favicon(host: string): Promise<string | null> {
  let p = cache.get(host)
  if (!p) {
    const api = typeof window !== 'undefined' ? window.helm?.web : undefined
    p = api ? api.favicon(host).catch(() => null) : Promise.resolve(null)
    cache.set(host, p)
  }
  return p
}

export function SiteIcon({ host, size = 12 }: { host: string; size?: number }) {
  const github = host === 'github.com' || host.endsWith('.github.com') || host === 'raw.githubusercontent.com' || host.endsWith('.github.io')
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    if (github || !host) return
    let alive = true
    void favicon(host).then((s) => alive && setSrc(s))
    return () => {
      alive = false
    }
  }, [host, github])
  if (github) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden className="shrink-0 text-fg" data-site-icon="github">
        <path d={GITHUB_PATH} />
      </svg>
    )
  }
  if (src) return <img src={src} width={size} height={size} alt="" aria-hidden className="shrink-0 rounded-[2px]" data-site-icon="favicon" />
  return <Globe size={size} strokeWidth={1.6} aria-hidden className="shrink-0 text-fg3" data-site-icon="globe" />
}

/** One chip. Inline in a sentence (`inline`) it sits on the text's baseline. */
export function SourceChip({ href, children, inline = false }: { href: string; children?: ReactNode; inline?: boolean }) {
  const link = useChatLink(href)
  const host = hostOf(href)
  const words = typeof children === 'string' ? children : Array.isArray(children) && children.every((c) => typeof c === 'string') ? children.join('') : undefined
  const label = words !== undefined ? sourceLabel(href, words) : undefined
  return (
    <a
      href={href}
      {...link}
      draggable={false}
      title={href}
      data-source-chip={host}
      className={cx(
        'sidebar-hover-row source-chip inline-flex max-w-[min(100%,280px)] items-center gap-[5px] rounded-[6px] border border-line2 bg-chip px-[6px] text-[12px] leading-[18px] text-fg2 no-underline hover:text-fg',
        inline ? 'mx-[1px] align-[-3px]' : 'h-[24px]'
      )}
    >
      <SiteIcon host={host} />
      <bdi className="min-w-0 truncate">{label ?? children}</bdi>
    </a>
  )
}

/** "Sources" under an answer: every web page it linked, once. */
export function SourcesRow({ sources, className }: { sources: Source[]; className?: string }) {
  if (!sources.length) return null
  return (
    <div className={cx('flex flex-wrap items-center gap-[6px]', className)} data-sources={sources.length}>
      <span className="mr-[2px] text-[12px] text-fg3">Sources</span>
      {sources.map((s) => (
        <SourceChip key={s.url} href={s.url}>
          {s.label}
        </SourceChip>
      ))}
    </div>
  )
}
