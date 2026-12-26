/**
 * What's new (gear menu): Helm's CHANGELOG.md, newest first, as a quiet
 * timeline: the date on the left, the release's title and its plain-English
 * bullets on the right.
 */
import changelog from '../../../../../CHANGELOG.md?raw'
import { FeatureShell } from '../FeatureShell'
import { FEATURE_INFO } from '../nav'
import { parseChangelog } from './changelog'

const RELEASES = parseChangelog(changelog)

export default function WhatsNewPage() {
  return (
    <FeatureShell title="What's new" subtitle={FEATURE_INFO['whats-new'].subtitle}>
      <ol className="flex flex-col" data-changelog>
        {RELEASES.map((r, i) => (
          <li key={`${r.date}-${r.title}`} className="settings-group grid grid-cols-[120px_1fr] gap-[24px] border-t border-line2 py-[22px] first:border-t-0 first:pt-[4px]">
            <div className="pt-[2px]">
              <div className="text-[13px] text-fg3 tabular-nums">{r.date}</div>
              {i === 0 && <div className="mt-[6px] inline-block rounded-[5px] bg-ink/[0.07] px-[6px] py-[1px] text-[11.5px] text-fg2">Latest</div>}
            </div>
            <div className="min-w-0">
              {r.title && <h2 className="text-[15.5px] leading-[22px] font-medium text-fg">{r.title}</h2>}
              <ul className="mt-[10px] flex flex-col gap-[9px]">
                {r.items.map((it, j) => (
                  <li key={j} className="flex gap-[10px] text-[13.5px] leading-[21px] text-fg2">
                    <span aria-hidden className="mt-[9px] h-[4px] w-[4px] shrink-0 rounded-[1px] bg-fg4" />
                    <span className="min-w-0 selectable">
                      {it.lead && <span className="font-medium text-fg">{it.lead} </span>}
                      {it.text}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ol>
    </FeatureShell>
  )
}
