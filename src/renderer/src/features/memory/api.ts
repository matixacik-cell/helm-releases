import { useEffect, useState } from 'react'
import type { MemoryApi, MemoryChat } from '@shared/memory'
import { useController } from '../../state/controller'

type List = Awaited<ReturnType<MemoryApi['list']>>
export function useMemory(): List | undefined
export function useMemory(chat: string): MemoryChat | undefined
export function useMemory(chat?: string) {
  const [data, set] = useState<List | MemoryChat>()
  useEffect(() => {
    const api = window.helm?.memory
    if (!api) return
    let generation = 0
    const refresh = (id?: string) => {
      if (id && id !== chat) return
      const request = ++generation
      void (chat ? api.chat(chat) : api.list()).then(value => {
        if (generation === request) set(value)
      }).catch(() => { if (generation === request) set(undefined) })
    }
    const off = api.onChange(refresh)
    refresh()
    return () => { generation++; off() }
  }, [chat])
  return data
}

export function useMemoryAction() {
  const { showToast } = useController()
  return async (action: Parameters<MemoryApi['act']>[0], done?: () => void) => {
    try {
      await window.helm.memory.act(action)
      done?.()
    } catch (e) {
      showToast(e instanceof Error ? e.message.replace(/^.*?: Error: /, '') : 'Could not update memory.')
    }
  }
}
