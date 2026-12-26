/**
 * Entry of the Dynamic Island page (island.html, window made by src/main/island).
 * Gets its view from main (`window.helmIsland`) and draws <Island>.
 */
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { IslandApi as BridgeApi, IslandView } from '@shared/island'
import { Island } from './Island'
import './island.css'

declare global {
  interface Window {
    helmIsland: BridgeApi
  }
}

function Root() {
  const api = window.helmIsland
  const [view, setView] = useState<IslandView | null>(null)
  useEffect(() => {
    const off = api.onView(setView)
    void api.current().then((v) => v && setView((cur) => cur ?? v))
    return off
  }, [api])
  if (!view || view.mode === 'hidden') return null
  return <Island view={view} api={api} />
}

createRoot(document.getElementById('island')!).render(
  <StrictMode>
    <Root />
  </StrictMode>
)
