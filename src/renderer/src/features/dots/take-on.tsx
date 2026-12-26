/**
 * Taking on a ready-made dot, for the Bot Marketplace and the page for someone who has none. It starts on the AI picked
 * for new chats; when that one cannot run a dot or bills a key, the model menu opens at the button first.
 */
import { useRef, useState, type ReactNode } from 'react'
import type { MarketBot } from '@shared/bot-market'
import { dotPlanProblem } from '@shared/dot-model'
import { DOT_NAME } from '@shared/edition'
import { billsKey } from '@shared/providers'
import { useController } from '../../state/controller'
import { DotModelMenu, chatAi, type DotAi } from './DotModelPicker'
import { addMarketBot } from './store'

/** `first` runs before its chat opens (it may cheer). `menu` goes somewhere on the page. */
export function useTakeOn(first?: () => Promise<void>): { adding: string | null; takeOn: (bot: MarketBot, button: HTMLElement) => void; menu: ReactNode } {
  const ctl = useController()
  const { brains, showToast } = ctl
  const [adding, setAdding] = useState<string | null>(null)
  // The AI picked for new chats bills a key: he picks this Dot's own first.
  const [choosing, setChoosing] = useState<MarketBot | null>(null)
  const anchor = useRef<HTMLElement | null>(null)
  const add = async (bot: MarketBot, ai?: DotAi) => {
    setAdding(bot.id)
    try {
      await first?.()
      if (!(await addMarketBot(bot, ai))) showToast(`${DOT_NAME.Dots} could not start on this computer.`)
    } catch (e) {
      showToast(e instanceof Error ? e.message : `Could not add ${bot.name}.`)
    } finally {
      setAdding(null)
    }
  }
  return {
    adding,
    takeOn: (bot, button) => {
      if (adding) return
      const ai = chatAi(ctl)
      const plan = dotPlanProblem(ai)
      if (plan || (ai.brain === 'deepseek' && billsKey(brains, ai.model))) {
        anchor.current = button
        setChoosing(bot)
        return showToast(plan ?? `Choose the AI for ${bot.name}. The one for new chats bills your API key.`)
      }
      void add(bot, ai)
    },
    menu: <DotModelMenu open={!!choosing} onClose={() => setChoosing(null)} anchor={anchor} value={chatAi(ctl)} onPick={(ai) => {
      const bot = choosing
      setChoosing(null)
      if (bot) void add(bot, ai)
    }} />
  }
}
