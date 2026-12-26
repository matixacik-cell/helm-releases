/**
 * Settings > Copies: every chat's private copy, grouped by project, with its
 * size, age and whether its work was brought back. Remove asks in place when
 * the copy still holds work.
 */
import { useCallback, useEffect, useState } from 'react'
import { MAX_COPIES, type CopyInfo } from '@shared/copies'
import { useController } from '../../state/controller'
import { cleanError, copiesApi } from '../../features/copies/api'
import { formatBytes, formatAge } from '../../features/copies/format'
import { Button, Group, Page, Row } from './ui'

/** Words, never dots. Amber = worth a look; it is not an error. */
const STATUS: Record<CopyInfo['status'], { label: string; tone: string }> = {
  'not-yet': { label: 'Not brought back', tone: 'text-amber' },
  'brought-back': { label: 'Brought back', tone: 'text-fg2' },
  'no-changes': { label: 'No changes', tone: 'text-fg4' },
  removed: { label: 'Removed', tone: 'text-fg4' }
}

export function CopiesPage() {
  const ctl = useController()
  const [copies, setCopies] = useState<CopyInfo[] | null>(null)
  const [sizes, setSizes] = useState<Record<string, number>>({})
  const [confirming, setConfirming] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const api = copiesApi()

  const load = useCallback(() => {
    if (!api) return setCopies([])
    void api.list().then(setCopies).catch(() => setCopies([]))
  }, [api])
  useEffect(load, [load])
  useEffect(() => api?.onEvent(load), [api, load])
  useEffect(() => {
    if (!api || !copies) return
    let live = true
    for (const c of copies) {
      if (sizes[c.id] !== undefined) continue
      void api.size(c.id).then((n) => live && setSizes((s) => ({ ...s, [c.id]: n }))).catch(() => undefined)
    }
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, copies])

  const remove = async (c: CopyInfo, force: boolean) => {
    setError(null)
    try {
      await api?.remove(c.id, force)
      setConfirming(null)
      setSizes(({ [c.id]: _gone, ...rest }) => rest)
      load()
    } catch (e) {
      setError(cleanError(e, 'Tinihero could not remove that copy.'))
    }
  }

  const titleOf = (c: CopyInfo) => ctl.state.chats[c.chatId]?.title ?? c.chatTitle
  const running = (c: CopyInfo) => !!ctl.state.chats[c.chatId]?.running
  const repos = [...new Set((copies ?? []).map((c) => c.repoRoot))]
  const count = copies?.length ?? 0

  return (
    <Page title="Copies" description="A chat started with Own copy works in a private copy of the project, so it cannot collide with other chats. Bring the changes back from the chat when it is done.">
      {error && <p className="px-[24px] text-[13px] text-red">{error}</p>}
      {copies && copies.length === 0 && (
        <Group>
          <Row label="No copies yet" hint="Pick Own copy under the message box of a new task in a git project." id="copies-empty" />
        </Group>
      )}
      {repos.map((repo) => {
        const inRepo = (copies ?? []).filter((c) => c.repoRoot === repo)
        return (
          <Group key={repo} title={inRepo[0]!.repoName}>
            {inRepo.map((c) => (
              <Row
                key={c.id}
                id={`copy-${c.id}`}
                label={c.chatGone ? `${c.chatTitle} (chat deleted)` : titleOf(c)}
                hint={`${c.branch} · ${sizes[c.id] === undefined ? 'measuring' : formatBytes(sizes[c.id]!)} · ${formatAge(c.createdAt)}`}
              >
                {confirming === c.id ? (
                  <>
                    <span className="text-[13px] text-fg2">Has work not brought back. Remove it?</span>
                    <Button tone="ghost" onClick={() => setConfirming(null)}>
                      Keep
                    </Button>
                    <Button tone="danger" onClick={() => void remove(c, true)} data-copy-remove-yes>
                      Remove
                    </Button>
                  </>
                ) : (
                  <>
                    <span data-copy-status={c.status} className={`text-[13px] ${STATUS[c.status].tone}`}>
                      {STATUS[c.status].label}
                    </span>
                    <Button
                      tone="default"
                      disabled={running(c)}
                      title={running(c) ? 'This chat is working' : undefined}
                      onClick={() => (c.status === 'not-yet' ? setConfirming(c.id) : void remove(c, false))}
                      data-copy-remove={c.id}
                    >
                      Remove
                    </Button>
                  </>
                )}
              </Row>
            ))}
          </Group>
        )
      })}
      <p className="px-[24px] text-[12.5px] leading-[18px] text-fg4">
        Tinihero keeps at most {MAX_COPIES} copies. When there are more it removes the oldest ones already brought back, and asks before touching work that is not.{count > MAX_COPIES ? ` You have ${count} now: remove the ones you no longer need.` : ''}
      </p>
    </Page>
  )
}
