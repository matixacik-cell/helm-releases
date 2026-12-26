import { useEffect, useRef, useState } from 'react'
import { Plus, Search, X } from 'lucide-react'
import { Button, TextField } from '../../components/settings/ui'
import { IconButton } from '../../components/ui/IconButton'
import ConnectorsTab from '../connectors/ConnectorsTab'
import type { Dot } from './data'
import { appName } from './real'

export function ConnectedAppsPanel({ dot, onClose }: { dot?: Dot; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [add, setAdd] = useState(0)
  useEffect(() => {
    dialog.current?.showModal()
    search.current?.focus()
  }, [])

  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) dialog.current?.close()
      }}
      aria-labelledby="dots-connect-apps-title"
      className="fixed inset-0 m-auto h-[min(740px,calc(100vh-40px))] w-[900px] max-w-[calc(100vw-32px)] overflow-visible rounded-[14px] border border-line3 bg-pop p-0 text-fg shadow-xl backdrop:bg-shade/[0.42] [&_[data-custom-sheet]]:absolute [&_[data-market-sheet]]:absolute"
      data-dots-connected-apps
    >
      <div className="@container flex h-full min-h-0 flex-col">
        <header className="shrink-0 border-b border-line px-[20px] pt-[16px] pb-[12px]">
          <div className="flex items-center justify-between gap-[12px]">
            <h1 id="dots-connect-apps-title" className="text-[17px] font-semibold">Connect apps</h1>
            <IconButton label="Close Connect apps" onClick={() => dialog.current?.close()}><X size={16} /></IconButton>
          </div>
          <div className="mt-[10px] flex flex-wrap items-center gap-[8px]">
            <label className="flex min-w-[180px] flex-1 items-center gap-[8px] rounded-[9px] border border-line2 bg-app px-[10px] text-fg3 focus-within:border-focus">
              <Search size={15} aria-hidden />
              <TextField
                ref={search}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search apps"
                placeholder="Search apps"
                className="min-w-0 flex-1 border-0 bg-transparent px-0"
              />
            </label>
            <Button onClick={() => setAdd((count) => count + 1)}>
              <Plus size={15} aria-hidden />
              Add a custom connector
            </Button>
          </div>
        </header>
        <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[6px] pt-[12px] pb-[22px]">
          <ConnectorsTab dots={{ query, add, assigned: dot ? { name: dot.name, apps: dot.apps.map(appName) } : undefined }} />
        </div>
      </div>
    </dialog>
  )
}
