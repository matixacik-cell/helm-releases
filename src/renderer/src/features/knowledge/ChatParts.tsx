/**
 * Knowledge in a chat, kept out of Composer.tsx / ChatView.tsx so other work
 * merges cleanly:
 * - KnowledgeMenuItems: the "+" menu's "Knowledge base" submenu (attach / detach to this chat).
 * - KnowledgeChips: the attached bases as chips in the composer (workspace ones can't be removed here).
 * - CitationChips: the sources an answer used, as small chips under it (click = open the source).
 */
import { BookOpen, Library, X } from 'lucide-react'
import type { KnowledgeCitation } from '@shared/knowledge'
import { itemCount } from '@shared/knowledge'
import { MenuItem, MenuLabel, MenuSeparator, MenuSub } from '../../components/ui/Menu'
import { Tooltip } from '../../components/ui/Tooltip'
import { cx } from '../../components/ui/cx'
import { basesForChat, inWorkspace, knowledgeApi, setDraftBases, useDraftBases, useKnowledgeList } from './api'
import { BaseIcon, SourceIcon } from './icons'
import { useOpenPage } from '../open'
import { useController } from '../../state/controller'
import { workspaceLook } from '../../lib/workspace-look'

/** Which bases this composer's chat (or the new-task draft) can search, and how. */
export function useChatBases(chatId: string | null, dir: string | undefined) {
  const all = useKnowledgeList()
  const draft = useDraftBases()
  const viaWorkspace = all.filter((b) => b.workspaces.some((w) => inWorkspace(w, dir)))
  const own = chatId ? all.filter((b) => b.chats.includes(chatId)) : all.filter((b) => draft.includes(b.id))
  const attached = chatId ? basesForChat(all, chatId, dir) : [...new Map([...viaWorkspace, ...own].map((b) => [b.id, b])).values()]
  return { all, own, viaWorkspace, attached }
}

export function KnowledgeMenuItems({ chatId, dir, onDone }: { chatId: string | null; dir: string | undefined; onDone: () => void }) {
  const { all, own, viaWorkspace } = useChatBases(chatId, dir)
  const draft = useDraftBases()
  const openPage = useOpenPage()
  const workspace = workspaceLook(useController().state.settings.appearance)
  const toggle = (id: string) => {
    const on = !own.some((b) => b.id === id)
    if (!chatId) setDraftBases(on ? [...draft, id] : draft.filter((x) => x !== id))
    else void knowledgeApi()?.attachChat(id, chatId, on)
  }
  return (
    <MenuSub icon={<Library size={15} strokeWidth={1.5} />} label={workspace ? 'Knowledge' : 'Knowledge base'} width={260}>
      {all.length === 0 ? (
        <MenuItem label="No knowledge bases yet" hint="Create one, then attach it here" disabled />
      ) : (
        <>
          <MenuLabel>Search it in this chat</MenuLabel>
          {all.map((b) => {
            const ws = viaWorkspace.some((x) => x.id === b.id)
            return (
              <MenuItem
                key={b.id}
                icon={<BaseIcon icon={b.icon} size={15} />}
                label={b.name}
                hint={ws ? 'Attached to this workspace' : itemCount(b.sources.length)}
                selected={ws || own.some((x) => x.id === b.id)}
                disabled={ws}
                onSelect={() => toggle(b.id)}
              />
            )
          })}
        </>
      )}
      <MenuSeparator />
      <MenuItem
        icon={<BookOpen size={15} strokeWidth={1.5} />}
        label="Manage knowledge bases…"
        hint="Or type @ and a knowledge base's name"
        onSelect={() => {
          onDone()
          openPage('knowledge')
        }}
      />
    </MenuSub>
  )
}

export function KnowledgeChips({ chatId, dir }: { chatId: string | null; dir: string | undefined }) {
  const { own, viaWorkspace } = useChatBases(chatId, dir)
  const draft = useDraftBases()
  const chips = [...viaWorkspace.map((b) => ({ b, ws: true })), ...own.filter((b) => !viaWorkspace.some((x) => x.id === b.id)).map((b) => ({ b, ws: false }))]
  if (chips.length === 0) return null
  return (
    <>
      {chips.map(({ b, ws }) => (
        <Tooltip key={b.id} label={ws ? `“${b.name}” is attached to this workspace: the AI searches it when it needs to` : `The AI searches “${b.name}” when it needs to`} side="top">
          <span
            className="pop-in inline-flex max-w-[240px] items-center gap-[6px] rounded-[6px] border border-line2 bg-raised py-[3px] pr-[3px] pl-[8px] text-[12.5px] text-fg"
            data-knowledge-chip={b.name}
          >
            <BaseIcon icon={b.icon} size={13} className="shrink-0 text-fg2" />
            <span className="truncate">{b.name}</span>
            {ws ? (
              <span className="pr-[5px]" />
            ) : (
              <button
                type="button"
                aria-label={`Detach ${b.name}`}
                onClick={() => (chatId ? void knowledgeApi()?.attachChat(b.id, chatId, false) : setDraftBases(draft.filter((x) => x !== b.id)))}
                className="rounded-[5px] p-[2px] text-fg3 hover:text-fg"
              >
                <X size={12} />
              </button>
            )}
          </span>
        </Tooltip>
      ))}
    </>
  )
}

/** "Sources" chips under an answer that used knowledge. */
export function CitationChips({ sources, className }: { sources: readonly KnowledgeCitation[]; className?: string }) {
  return (
    <div className={cx('flex flex-wrap items-center gap-[6px] px-[8px]', className)} data-citations>
      <span className="mr-[2px] text-[12px] text-fg4">Sources</span>
      {sources.map((s) => (
        <Tooltip key={`${s.baseId}/${s.sourceId}`} label={`${s.baseName} / ${s.path}`} side="top">
          <button
            type="button"
            onClick={() => void knowledgeApi()?.openSource(s.baseId, s.path).catch(() => undefined)}
            className="inline-flex h-[24px] max-w-[260px] items-center gap-[5px] rounded-[6px] border border-line2 bg-raised px-[7px] text-[12px] text-fg2 hover:text-fg"
            data-citation={s.title}
          >
            <SourceIcon kind={s.kind} size={12} className="shrink-0 text-fg3" />
            <span className="truncate">{s.title}</span>
            <span className="shrink-0 text-fg4">· {s.baseName}</span>
          </button>
        </Tooltip>
      ))}
    </div>
  )
}
