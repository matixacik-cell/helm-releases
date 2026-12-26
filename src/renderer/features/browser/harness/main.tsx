/**
 * Test/screenshot harness for <BrowserPanel>. Built and run ONLY by
 * src/main/browser/e2e (hidden Electron); never part of the Helm app.
 */
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserPanel } from '../BrowserPanel'
import './harness.css'

interface HarnessBridge {
  chatId: string
  scenario: string
  onPreview(cb: (dataUrl: string | null) => void): () => void
  ready(): void
}

const harness = (window as unknown as { harness: HarnessBridge }).harness

function Harness() {
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => harness.onPreview(setPreview), [])
  useEffect(() => {
    requestAnimationFrame(() => harness.ready())
  }, [])
  return (
    <div className="h-full border-l border-ink/[0.08]">
      <BrowserPanel chatId={harness.chatId} pagePreview={preview ?? undefined} onClose={harness.scenario.startsWith('shot') ? () => undefined : undefined} />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Harness />
  </StrictMode>
)
