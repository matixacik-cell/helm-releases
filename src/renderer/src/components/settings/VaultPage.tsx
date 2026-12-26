import { useEffect, useRef, useState } from 'react'
import { AppWindow, FileUp, Globe, KeyRound, LockKeyhole, Plus, Search, Trash2 } from 'lucide-react'
import { detailKinds, type Detail, type Login, type VaultRequest, type VaultView } from '@shared/logins'
import { isWin } from '../../lib/platform'
import { useController } from '../../state/controller'
import { Sheet } from '../together/Sheet'
import { Button, Group, Page, Row, Segmented, Select, TextField } from './ui'

type Entry = Login | Detail
const blankLogin: Login = { id: '', kind: 'site', place: '', username: '', label: '' }
const blankDetail: Detail = { id: '', kind: 'Full name', label: '', value: '' }
const appName = (id: string) => /\.exe$/i.test(id) ? id.slice(0, -4) : id.split('.').at(-1)
const name = (entry: Entry) => 'place' in entry ? (entry.kind === 'app' ? appName(entry.place) : entry.place) : entry.kind === 'Other' ? entry.label : entry.kind

export function VaultPage({ logins }: { logins: boolean }) {
  const example = useController().flags.vault
  const pc = isWin()
  const [data, setData] = useState<VaultView>(example ?? { logins: [], details: [] })
  const [query, setQuery] = useState('')
  const [edit, setEdit] = useState<Entry>()
  const [remove, setRemove] = useState<Entry>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [storage, setStorage] = useState(example?.storage)
  const password = useRef<HTMLInputElement>(null)
  const title = logins ? 'Logins' : 'My details'
  const add = logins ? 'Add login' : 'Add detail'
  const action = edit?.id ? (logins ? 'Replace login' : 'Edit detail') : add
  const close = () => { setEdit(undefined); setRemove(undefined); setError('') }

  async function request(req: VaultRequest) {
    if (busy) return
    setBusy(true)
    try {
      const result = await window.helm!.vault!(req)
      setStorage(result.storage)
      if (result.error) { setError(result.error); return }
      if (req.action === 'app') {
        if (result.bundleId && edit && 'place' in edit) setEdit({ ...edit, place: result.bundleId })
        return
      }
      setData(result)
      close()
    } catch { setError('Tinihero couldn’t open your saved logins. Try again.') }
    finally { setBusy(false) }
  }
  useEffect(() => {
    if (example) return
    void request({ action: 'list' })
    return () => { void window.helm?.vault?.({ action: 'forget' }) }
  }, [example])

  const entries = logins ? data.logins.filter(l => [l.place, l.label, l.username].some(s => s.toLowerCase().includes(query.trim().toLowerCase()))) : data.details
  const result = data.imported
  const warning = error && <p role="alert" className="text-[13px] text-red">{error}</p>
  const rows = (items: Entry[]) => items.map(entry =>
    <Row key={entry.id} icon={'place' in entry ? entry.kind === 'site' ? Globe : AppWindow : undefined}
      label={<div className="flex items-center gap-[10px]"><span className="truncate">{name(entry)}</span>
        {entry.label && entry.kind !== 'Other' && <span className="truncate text-[12px] text-fg3">{entry.label}</span>}</div>}
      hint={'place' in entry ? <div className="truncate">{entry.username}</div> : undefined}>
      {'place' in entry ? <span className="mr-3 tracking-[2px] text-fg3" aria-label="Saved password">••••••••</span>
        : <span className="mr-3 max-w-[280px] truncate text-[13px] text-fg2">{entry.value}</span>}
      <Button onClick={() => setEdit(entry)}>{logins ? 'Replace' : 'Edit'}</Button>
      <Button tone="ghost" aria-label={'Delete ' + name(entry)} onClick={() => setRemove(entry)}><Trash2 size={15} /></Button>
    </Row>)

  return <Page title={title} description={`Tinihero encrypts these on this ${pc ? 'PC' : 'Mac'}. The AI never sees your passwords.`} action={<div className="flex gap-2">
    {logins && <Button disabled={busy || !!storage} onClick={() => void request({ action: 'import' })}><FileUp size={14} />Import CSV</Button>}
    <Button tone="primary" disabled={busy || !!storage} onClick={() => setEdit(logins ? blankLogin : blankDetail)}><Plus size={15} />{add}</Button>
  </div>}>
    {!edit && !remove && !storage && warning}
    {storage && <Group title={logins ? 'Saved logins' : 'Personal details'}>
      {storage === 'off'
        ? <Row icon={LockKeyhole} label={`Encrypted storage doesn’t work on this ${pc ? 'PC' : 'Mac'}`} hint={(pc ? 'It needs the PC’s security chip (TPM). ' : '') + 'Tinihero won’t save passwords here, because it never keeps them unencrypted.'} />
        : <Row icon={LockKeyhole} label="Tinihero can’t open your saved logins" hint={`They were saved on another ${pc ? 'PC or Windows account' : 'Mac'}, or the file is damaged. Starting again keeps the old file, unopened.`}>
          <Button disabled={busy} onClick={() => void request({ action: 'reset' })}>Start again</Button>
        </Row>}
    </Group>}
    {result && <Group title="Import complete">
      <Row icon={LockKeyhole} label={result.added + ' added, ' + result.existing + ' already saved' + (result.skipped ? ', ' + result.skipped + ' skipped' : '')}
        hint="The export still contains readable passwords.">
        <Button tone="ghost" onClick={() => void request({ action: 'forget' })}>Keep file</Button>
        <Button disabled={busy} onClick={() => void request({ action: 'trash' })}>Move file to {pc ? 'Recycle Bin' : 'Trash'}</Button>
      </Row>
    </Group>}
    {!storage && !entries.length && !query && <Group title={logins ? 'Saved logins' : 'Personal details'}>
      <Row icon={logins ? KeyRound : undefined} label={logins ? 'No logins yet' : 'No details yet'}
        hint={logins ? `${pc ? 'Ask Tinihero to sign you in on any sign-in page and it asks' : 'Say “sign in” on any sign-in page and Tinihero asks'} for it once. Or import a CSV file from Chrome or Apple Passwords.`
          : pc ? 'Add your name, email or address. Tinihero can’t fill forms with them on Windows yet.' : 'Add your name, email or address to start filling forms.'} />
    </Group>}
    {logins && data.logins.length > 0 && <Group title="Saved logins" action={<div className="relative">
      <Search size={14} className="absolute left-[10px] top-[8px] text-fg3" />
      <TextField aria-label="Search logins" placeholder="Search logins" className="pl-[30px]" value={query} onChange={e => setQuery(e.target.value)} />
    </div>} footer="Open the sign-in page and say “Sign me in.” If you have two accounts, name one, like “Sign in with my school account.”">
      {entries.length ? rows(entries) : <Row label="No matching logins" />}
    </Group>}
    {!logins && data.details.length > 0 && <>
      {(['Contact', 'Address', 'Other details'] as const).map((group, i) => {
        const items = data.details.filter(d => {
          const index = detailKinds.indexOf(d.kind)
          return (index < 5 ? 0 : index < 11 ? 1 : 2) === i
        })
        return items.length ? <Group title={group} key={group}>{rows(items)}</Group> : null
      })}
    </>}
    {edit && <Sheet title={action} label={action} onClose={close}>
      <form className="mt-4 flex flex-col gap-3 text-[13px] text-fg2" autoComplete="off" onSubmit={e => {
        e.preventDefault()
        if ('place' in edit && password.current) {
          void request({ action: 'login', login: edit, password: password.current.value })
          password.current.value = ''
        } else if ('value' in edit) void request({ action: 'detail', detail: edit })
      }}>
        {'place' in edit ? <>
          <div className="flex"><Segmented label="Save for" value={edit.kind} options={[{ id: 'site', label: 'Website' }, { id: 'app', label: pc ? 'Windows app' : 'Mac app' }]}
            onChange={kind => setEdit({ ...edit, kind, place: '' })} /></div>
          {edit.kind === 'site' ? <label className="grid gap-1">Website<TextField autoFocus required placeholder="example.com" value={edit.place}
            onChange={e => setEdit({ ...edit, place: e.target.value })} /></label>
            : <div className="flex items-center gap-3"><Button onClick={() => void request({ action: 'app' })}>Choose app</Button>
              <span className="truncate">{edit.place || `Select the ${pc ? 'Windows' : 'Mac'} app you sign in to.`}</span></div>}
          <label className="grid gap-1">Username or email<TextField required spellCheck={false} value={edit.username}
            onChange={e => setEdit({ ...edit, username: e.target.value })} /></label>
          <label className="grid gap-1">{edit.id ? 'New password' : 'Password'}
            <TextField required ref={password} type="password" autoComplete="new-password" spellCheck={false}
              onCopy={e => e.preventDefault()} onCut={e => e.preventDefault()} /></label>
        </> : <>
          <div className="flex items-center justify-between">Detail
            <Select label="Detail" value={edit.kind} options={detailKinds.map(id => ({ id, label: id }))}
              onChange={kind => setEdit({ ...edit, kind })} /></div>
          <label className="grid gap-1">Value<TextField required autoFocus value={edit.value} onChange={e => setEdit({ ...edit, value: e.target.value })} /></label>
        </>}
        <label className="grid gap-1">{edit.kind === 'Other' ? 'Label' : 'Label (optional)'}
          <TextField required={edit.kind === 'Other'} maxLength={40} placeholder={edit.kind === 'Other' ? 'Job title' : 'Work'} value={edit.label}
            onChange={e => setEdit({ ...edit, label: e.target.value })} /></label>
        <p className="text-[12px] text-fg3">{logins ? 'Once saved, you can replace this password but can’t show it again.' : 'Leave out passwords, security codes, card, bank and ID numbers.'}</p>
        {warning}
        <div className="mt-1 flex justify-end gap-2"><Button onClick={close}>Cancel</Button>
          <Button type="submit" tone="primary" disabled={busy || ('place' in edit && !edit.place)}>{edit.id ? 'Save changes' : add}</Button></div>
      </form>
    </Sheet>}
    {remove && <Sheet label="Confirm deletion" title={'Delete ' + name(remove) + '?'} onClose={close}>
      <p className="my-4 text-[13px] text-fg2">{logins ? 'Tinihero will forget this login. This won’t delete your account.' : 'Tinihero will forget this detail.'}</p>
      {warning}
      <div className="flex justify-end gap-2"><Button onClick={close}>Cancel</Button>
        <Button tone="danger" disabled={busy} onClick={() => void request({ action: 'delete', id: remove.id })}>Delete</Button></div>
    </Sheet>}
  </Page>
}
