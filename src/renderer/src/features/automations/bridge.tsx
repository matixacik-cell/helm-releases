/**
 * Connects the window to main's automations: keeps the page's snapshot fresh and
 * turns every run into a normal task (`chat/adopt`), including runs that happened
 * while Helm was closed. Mounted once, inside the controller.
 */
import { useEffect, useRef } from 'react'
import { useController } from '../../state/controller'
import { automationsApi, setAutomationsSnapshot } from './state'

export function AutomationsBridge() {
  const { state, dispatch } = useController()
  const chats = useRef(state.chats)
  chats.current = state.chats
  useEffect(() => {
    const api = automationsApi()
    if (!api) return
    const offAdopt = api.onAdopt((a) => dispatch({ type: 'chat/adopt', adopt: a }))
    const offChanged = api.onChanged((s) => setAutomationsSnapshot(s))
    // Runs this window already shows as tasks; main sends the rest (and its state).
    const known = Object.values(chats.current)
      .map((c) => c.automation?.runId)
      .filter((x): x is string => !!x)
    api.hello(known)
    return () => {
      offAdopt()
      offChanged()
    }
  }, [dispatch])
  return null
}
