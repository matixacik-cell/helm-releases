/**
 * Proof grid (brand-marks): every model and service mark Helm draws (components/ui/brandMarkPaths.ts,
 * shared/model-family.ts), by the real <BrandIcon> on the theme's own colors, plus the server glyph
 * an own-server model keeps when its name says nothing. `npm run shots -- brand-marks--dark brand-marks--light --sizes=1100x620`.
 */
import { createRoot } from 'react-dom/client'
import { ALL_FAMILIES } from '@shared/model-family'
import { BrandIcon } from '../components/ui/BrandIcon'
import type { BrandMark } from '../components/ui/brandMarkPaths'

const SERVICES: [BrandMark, string][] = [['anthropic', 'Anthropic'], ['openrouter', 'OpenRouter'], ['github', 'GitHub (Copilot)']]
const EXAMPLES: [string, BrandMark | null][] = [
  ['bleeding_edge on Our server, its server says DeepSeek-V4.1-Flash', 'deepseek'],
  ['openrouter: moonshotai/kimi-k2', 'kimi'],
  ['own server: qwen3-coder', 'qwen'],
  ['own server: my-model (says nothing)', null]
]

function Cell({ mark, label, hint }: { mark: BrandMark | null; label: string; hint?: string }) {
  return (
    <div className="flex items-center gap-[12px] rounded-[10px] border border-line2 bg-raised px-[14px] py-[12px]" data-mark-cell={mark ?? 'server'}>
      <BrandIcon mark={mark} size={26} />
      <div className="min-w-0">
        <div className="truncate text-[14px] text-fg">{label}</div>
        {hint && <div className="truncate text-[12px] text-fg3">{hint}</div>}
      </div>
    </div>
  )
}

export async function mountBrandMarks(): Promise<void> {
  const host = document.createElement('div')
  host.setAttribute('data-brand-marks', '')
  host.className = 'fixed inset-0 z-[2147483647] overflow-auto bg-app p-[36px] text-fg'
  document.body.appendChild(host)
  createRoot(host).render(
    <div className="flex flex-col gap-[22px]">
      <section>
        <h2 className="mb-[12px] text-[15px] text-fg2">Model families (the model that answers)</h2>
        <div className="grid grid-cols-5 gap-[10px]">
          {ALL_FAMILIES.map((f) => <Cell key={f.name} mark={f.mark} label={f.name} />)}
        </div>
      </section>
      <section>
        <h2 className="mb-[12px] text-[15px] text-fg2">Services</h2>
        <div className="grid grid-cols-5 gap-[10px]">
          {SERVICES.map(([mark, label]) => <Cell key={mark} mark={mark} label={label} />)}
          <Cell mark={null} label="Your own server" hint="when nothing says which model" />
        </div>
      </section>
      <section>
        <h2 className="mb-[12px] text-[15px] text-fg2">Examples</h2>
        <div className="grid grid-cols-2 gap-[10px]">
          {EXAMPLES.map(([label, mark]) => <Cell key={label} mark={mark} label={label} />)}
        </div>
      </section>
    </div>
  )
}
