/** Add connector: a short form (a program or an address, private values) or Paste JSON (`mcpServers`). */
import { useEffect, useState, type ReactNode } from 'react'
import { Braces, Plug, X } from 'lucide-react'
import type { ParsedJson } from '@shared/connectors'
import { Button, TextField } from '../../components/settings/ui'
import { cx } from '../../components/ui/cx'
import { connectorsApi } from './api'
import { splitCommand } from './custom'
import { useEscape } from './EntrySheet'


export function CustomSheet({ onClose, onAdded }: { onClose: () => void; onAdded: (names: string[]) => void | Promise<void> }) {
  const [mode, setMode] = useState<'form' | 'json'>('form')
  const [name, setName] = useState('')
  const [type, setType] = useState<'program' | 'address'>('program')
  const [command, setCommand] = useState('')
  const [url, setUrl] = useState('')
  const [pairs, setPairs] = useState<{ key: string; value: string }[]>([{ key: '', value: '' }])
  const [json, setJson] = useState('')
  const [preview, setPreview] = useState<ParsedJson | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEscape(onClose)

  useEffect(() => {
    if (mode !== 'json' || !json.trim()) return setPreview(null)
    const t = setTimeout(() => void connectorsApi()?.parseJson(json).then(setPreview).catch(() => setPreview(null)), 150)
    return () => clearTimeout(t)
  }, [json, mode])

  const split = splitCommand(command)
  const formOk = name.trim() && (type === 'program' ? !!split : /^https?:\/\//.test(url.trim()))
  const add = async () => {
    const a = connectorsApi()
    if (!a) return
    setBusy(true)
    setProblem(null)
    const values = Object.fromEntries(pairs.filter((p) => p.key.trim() && p.value).map((p) => [p.key.trim(), p.value]))
    const input =
      mode === 'json'
        ? { json }
        : [type === 'program' ? { name: name.trim(), command: split!.command, args: split!.args, env: values } : { name: name.trim(), url: url.trim(), headers: values }]
    const r = await a.addCustom(input).catch(() => ({ added: [] as string[], problem: 'Tinihero could not save it.' }))
    setBusy(false)
    if (r.added.length) await onAdded(r.added)
    else setProblem(r.problem ?? 'Nothing was added.')
  }

  return (
    <aside role="dialog" aria-label="Add a custom connector" data-custom-sheet className="ux-side-in fixed top-[48px] right-[8px] bottom-[8px] z-[30] flex w-[420px] flex-col overflow-hidden rounded-[12px] border border-line3 bg-pop">
      <div className="flex items-start gap-[12px] border-b border-line px-[18px] pt-[18px] pb-[14px]">
        <div className="min-w-0 flex-1">
          <h2 className="text-[16px] leading-[22px] font-medium text-fg">Add custom</h2>
          <p className="mt-[2px] text-[12.5px] leading-[18px] text-fg3">Any MCP server: a program on this computer, or an address on the web.</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded-[6px] p-[5px] text-fg3 hover:text-fg">
          <X size={15} strokeWidth={1.6} />
        </button>
      </div>
      <div className="px-[18px] pt-[14px]">
        <div role="radiogroup" aria-label="How" className="flex rounded-[9px] border border-line2 bg-app p-[2px]">
          {(
            [
              ['form', 'Fill in', Plug],
              ['json', 'Paste JSON', Braces]
            ] as const
          ).map(([id, label, I]) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={mode === id}
              data-custom-mode={id}
              onClick={() => setMode(id)}
              className={cx('flex h-[26px] flex-1 items-center justify-center gap-[6px] rounded-[7px] text-[12.5px]', mode === id ? 'bg-seg-on text-fg' : 'text-fg3 hover:text-fg2')}
            >
              <I size={13} strokeWidth={1.6} />
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[18px] py-[16px]">
        {mode === 'form' ? (
          <div className="flex flex-col gap-[14px]">
            <Field label="Name">
              <TextField value={name} onChange={(e) => setName(e.target.value)} placeholder="my-tools" aria-label="Name" data-custom-name />
            </Field>
            <Field label="It is">
              <div className="flex gap-[6px]">
                {(
                  [
                    ['program', 'A program'],
                    ['address', 'An address']
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={type === id}
                    onClick={() => setType(id)}
                    data-custom-type={id}
                    className={cx('h-[30px] flex-1 rounded-[8px] border text-[12.5px]', type === id ? 'border-line3 bg-ink/[0.06] text-fg' : 'border-line2 text-fg3 hover:text-fg2')}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </Field>
            {type === 'program' ? (
              <Field label="Command" hint="What runs it, exactly as you would type it. Pin a version (pkg@1.2.3).">
                <TextField value={command} onChange={(e) => setCommand(e.target.value)} placeholder="npx -y @modelcontextprotocol/server-filesystem@2026.1.14 ~/Documents" aria-label="Command" spellCheck={false} className="font-mono text-[12px]" data-custom-command />
              </Field>
            ) : (
              <Field label="Address" hint="Its MCP address. If it needs a sign-in, Tinihero opens its page.">
                <TextField value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://mcp.example.com/mcp" aria-label="Address" spellCheck={false} data-custom-url />
              </Field>
            )}
            <Field label={type === 'program' ? 'Private values (environment)' : 'Private values (headers)'} hint="Kept in a private file on this computer, never shown again.">
              <div className="flex flex-col gap-[6px]">
                {pairs.map((p, i) => (
                  <div key={i} className="flex gap-[6px]">
                    <TextField value={p.key} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} placeholder={type === 'program' ? 'API_KEY' : 'Authorization'} aria-label="Name of the value" spellCheck={false} className="w-[150px] font-mono text-[12px]" />
                    <TextField type="password" autoComplete="off" value={p.value} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} placeholder="Value" aria-label="Value" className="min-w-0 flex-1" />
                  </div>
                ))}
                <button type="button" onClick={() => setPairs([...pairs, { key: '', value: '' }])} className="self-start rounded-[6px] px-[6px] py-[3px] text-[12px] text-fg3 hover:text-fg">
                  + Another value
                </button>
              </div>
            </Field>
          </div>
        ) : (
          <div className="flex flex-col gap-[10px]">
            <p className="text-[12.5px] leading-[18px] text-fg3">Paste an mcpServers block, the way a server’s README or Claude Code shows it.</p>
            <textarea
              value={json}
              onChange={(e) => setJson(e.target.value)}
              spellCheck={false}
              aria-label="JSON"
              placeholder={'{\n  "mcpServers": {\n    "my-server": {\n      "command": "npx",\n      "args": ["-y", "my-mcp@1.0.0"]\n    }\n  }\n}'}
              className="h-[200px] w-full resize-none rounded-[8px] border border-line2 bg-field px-[10px] py-[8px] font-mono text-[12px] leading-[18px] text-fg placeholder:text-fg4 focus:border-focus"
              data-custom-json
            />
            {preview && (
              <div className="flex flex-col gap-[6px]" data-custom-preview>
                {preview.servers.map((p) => (
                  <div key={p.name} className="flex items-center gap-[9px] rounded-[8px] border border-line2 bg-app px-[10px] py-[7px]">
                    <span className="text-[12.5px] font-medium text-fg">{p.name}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-fg3">{p.detail}</span>
                    {p.hiddenValues > 0 && <span className="shrink-0 text-[11.5px] text-fg4">{p.hiddenValues} private</span>}
                    {p.taken && <span className="shrink-0 text-[11.5px] text-fg4">renamed</span>}
                  </div>
                ))}
                {preview.problem && <p className="text-[12px] text-fg3">{preview.problem}</p>}
              </div>
            )}
          </div>
        )}
        {problem && (
          <p className="mt-[12px] text-[12.5px] text-red" data-custom-problem>
            {problem}
          </p>
        )}
      </div>
      <div className="flex items-center justify-end gap-[8px] border-t border-line px-[18px] py-[14px]">
        <Button tone="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button tone="primary" disabled={busy || (mode === 'form' ? !formOk : !preview?.servers.length)} onClick={() => void add()} data-custom-add>
          {mode === 'json' && preview?.servers.length ? `Add ${preview.servers.length}` : 'Add'}
        </Button>
      </div>
    </aside>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-[6px]">
      <span className="text-[12.5px] text-fg2">{label}</span>
      {children}
      {hint && <span className="text-[12px] leading-[17px] text-fg4">{hint}</span>}
    </div>
  )
}
