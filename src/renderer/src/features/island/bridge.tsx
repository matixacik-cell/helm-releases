/**
 * The main window's half of the Dynamic Island (src/shared/island.ts): while it is
 * turned on, send main a snapshot of the tasks whenever it changes (text streaming
 * in does not change it, so nothing is sent per token), and carry out what the
 * island asks for that only this window can do: open a chat, approve or revise a plan.
 */
import { useEffect, useRef } from 'react'
import type { IslandAction } from '@shared/island'
import { useController } from '../../state/controller'
import { islandSnapshot } from './snapshot'

export function IslandBridge() {
  const ctl = useController()
  const { state } = ctl
  const on = state.settings.island.enabled
  const latest = useRef(ctl)
  latest.current = ctl
  const sent = useRef('')
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // A new snapshot when the chats change: at most one every 50 ms while text streams in
  // (a throttle, so a long answer never starves it), sent only when it differs.
  useEffect(() => {
    if (!on) {
      sent.current = ''
      return
    }
    const run = () => {
      pending.current = undefined
      const snap = islandSnapshot(latest.current.state)
      const json = JSON.stringify(snap)
      if (json === sent.current) return
      sent.current = json
      window.helm.island.publish(snap)
    }
    // Helm's window closed (hidden): Chromium slows its timers to ~1 s, so send right away.
    if (document.visibilityState === 'hidden') {
      clearTimeout(pending.current)
      run()
      return
    }
    if (pending.current) return
    pending.current = setTimeout(run, 50)
  }, [on, state.chats, state.projects])
  useEffect(() => () => clearTimeout(pending.current), [])

  // The switch in Settings: tell main at once (not after the usual 250 ms save delay), so
  // the island appears (or goes) the moment the user flips it.
  const firstOn = useRef(true)
  useEffect(() => {
    if (firstOn.current) {
      firstOn.current = false
      return
    }
    void window.helm.settings.save(latest.current.state.settings).catch(() => undefined)
  }, [on])

  // Main asks again (the island was just made, or a display changed).
  useEffect(
    () =>
      window.helm.island.onResend(() => {
        const snap = islandSnapshot(latest.current.state)
        sent.current = JSON.stringify(snap)
        window.helm.island.publish(snap)
      }),
    []
  )

  useEffect(
    () =>
      window.helm.island.onAction((a: IslandAction) => {
        const c = latest.current
        if (a.type === 'open') {
          if (a.chatId) c.openChat(a.chatId)
          return
        }
        if (a.type === 'respond' || a.type === 'stop') return // main answers approvals and stops itself
        const chat = c.state.chats[a.chatId]
        const plan = chat?.timeline.find((i) => i.kind === 'plan' && i.id === a.planId)
        if (!chat || !plan || plan.kind !== 'plan' || plan.state !== 'open') return
        if (a.type === 'approve-plan') c.approvePlan(chat, a.planId)
        else {
          c.openChat(chat.id)
          c.revisePlan(chat, a.planId)
        }
      }),
    []
  )
  return null
}
