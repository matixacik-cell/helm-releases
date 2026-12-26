import { useState } from 'react'
import { Bookmark, MessageSquare, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { PRIVATE_MEMORY, privateMemory, type MemoryDraft, type MemoryNote } from '@shared/memory'
import { Button } from '../../components/settings/ui'
import { useController } from '../../state/controller'
import { isArchived } from '../../state/store'
import { FeatureEmpty, FeatureShell } from '../FeatureShell'
import { useMemory, useMemoryAction } from './api'

export default function MemoryPage() {
  const data = useMemory()
  const [query, search] = useState('')
  const [draft, edit] = useState<MemoryDraft>()
  const [busy, setBusy] = useState(false)
  const act = useMemoryAction()
  const notes = data?.notes.filter(n => [n.title, n.text].some(s => s.toLowerCase().includes(query.trim().toLowerCase())))
  const secret = draft && privateMemory(draft.title + '\n' + draft.text)
  const save = async () => {
    if (!draft || busy) return
    setBusy(true)
    await act({ kind: 'save', note: draft }, () => { edit(undefined); search('') })
    setBusy(false)
  }
  return <FeatureShell title="Memory"
    subtitle={data?.enabled === false ? 'Memory is off. Your notes stay here.' : 'New chats start with these notes. Your model can suggest a note, and you decide what to save.'}
    actions={<Button tone="primary" disabled={!data || !!draft} onClick={() => edit({ title: '', text: '' })}><Plus size={15} /> Add note</Button>}
    filters={<label className="flex h-[34px] w-full max-w-[360px] items-center gap-2 rounded-[9px] bg-raised px-3 text-fg3 focus-within:outline focus-within:outline-focus">
      <Search size={15} />
      <input type="search" aria-label="Search memory" placeholder="Search notes" className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none" value={query} onChange={e => search(e.target.value)} />
    </label>}>
    {data?.error && <p role="alert" className="mb-3 text-[13px] text-red">{data.error}</p>}
    {!!data?.skipped && <p className="mb-3 text-[13px] text-fg3">Skipped {data.skipped} files. Check for secrets, empty notes or files over 32 KB.</p>}
    {draft && <section className="mb-4 flex flex-col gap-3 rounded-xl bg-raised p-4">
      <input autoFocus aria-label="Note title" placeholder="Title" maxLength={180} value={draft.title} onChange={e => edit({ ...draft, title: e.target.value })}
        className="min-w-0 bg-transparent text-[16px] font-medium text-fg outline-none" />
      <textarea aria-label="Note text" placeholder="What should new chats know?" rows={5} value={draft.text} onChange={e => edit({ ...draft, text: e.target.value })}
        className="selectable resize-y rounded-lg bg-app p-3 text-[14px] leading-[22px] text-fg" />
      {secret && <p role="alert" className="text-[13px] text-red">{PRIVATE_MEMORY}</p>}
      <div className="flex justify-end gap-2">
        <Button tone="ghost" disabled={busy} onClick={() => edit(undefined)}>Cancel</Button>
        <Button tone="primary" disabled={busy || secret || !draft.text.trim() || !draft.title.trim()} onClick={() => void save()}>Save</Button>
      </div>
    </section>}
    {!draft && !notes?.length && data && <FeatureEmpty icon={Bookmark} title={query ? 'No matching notes' : 'What should new chats know?'}
      text={query ? 'Try another word.' : 'Add a note here or type “remember that” followed by a preference in a chat.'} />}
    {notes?.map(n => <Note key={n.id} note={n} disabled={!!draft} edit={() => {
      edit(n)
      document.querySelector('[data-feature-page="memory"] [data-nav-scroll]')?.scrollTo(0, 0)
    }} />)}
  </FeatureShell>
}

function Note({ note, disabled, edit }: { note: MemoryNote; disabled: boolean; edit: () => void }) {
  const { state, openChat } = useController()
  const chat = note.source ? state.chats[note.source] : undefined
  const [confirm, ask] = useState(false)
  const act = useMemoryAction()
  const date = note.lastUsed && new Date(note.lastUsed).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  return <article className="group py-5 [&+article]:border-t [&+article]:border-line" data-memory-note>
    <div className="flex items-start gap-2">
      <h2 className="min-w-0 flex-1 text-[16px] leading-[26px] font-medium text-fg [overflow-wrap:anywhere]">{note.title}</h2>
      <Button tone="ghost" disabled={disabled} onClick={edit} aria-label={'Edit ' + note.title}><Pencil size={14} /></Button>
      <Button tone="ghost" disabled={disabled} onClick={() => ask(true)} aria-label={'Delete ' + note.title}><Trash2 size={14} /></Button>
    </div>
    {note.text !== note.title && <p className="selectable mt-1 max-h-[240px] overflow-auto text-[14px] leading-[22px] whitespace-pre-wrap text-fg2 [overflow-wrap:anywhere]">{note.text}</p>}
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-fg3">
      {chat && !isArchived(chat) ? <button className="inline-flex max-w-full items-center gap-1.5 hover:text-fg hover:underline" onClick={() => openChat(chat.id)}>
        <MessageSquare size={13} className="shrink-0" /><span className="truncate">{chat.title}</span>
      </button> : <span>{chat ? 'Archived chat' : note.source ? 'Original chat unavailable' : 'Added by you'}</span>}
      <span>{date ? 'Last given to a chat ' + date : 'Not given to a chat yet'}</span>
    </div>
    {confirm && <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-fg">
      Delete this Markdown file?
      <Button onClick={() => ask(false)}>Cancel</Button>
      <Button tone="danger" disabled={disabled} onClick={() => void act({ kind: 'remove', id: note.id, version: note.version })}>Delete file</Button>
    </div>}
  </article>
}
