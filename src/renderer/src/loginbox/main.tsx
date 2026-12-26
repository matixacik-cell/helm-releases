import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { LoginBoxApi } from '@shared/logins'
import { LoginBox } from './LoginBox'
import '../styles.css'

declare global {
  interface Window { helmLogin: LoginBoxApi }
}

const api = window.helmLogin
void api.current().then(view => {
  if (!view) return
  // The app window's look drives the same tokens here.
  const root = document.documentElement
  Object.assign(root.dataset, view.look, { theme: view.theme })
  for (const [name, value] of Object.entries(view.vars)) root.style.setProperty(name, value)
  // Inline: the app's own page color would show as a strip under the form.
  document.body.style.background = 'var(--color-pop)'
  createRoot(document.getElementById('login')!).render(<StrictMode><LoginBox view={view} api={api} /></StrictMode>)
})
