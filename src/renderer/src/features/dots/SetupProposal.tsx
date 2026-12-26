/**
 * A dot's cards in its chat, each ONE question with lettered choices:
 *  - setup (the AI's propose_setup: shared/dots.ts): one card open at a time, the answered ones
 *    folded to a line. A yes is saved at once by main (DotsApi.apply), even while the dot works;
 *    once every open card is answered the dot hears all the answers in one quiet message
 *    (setup-summary.ts). A question's answer goes to it as the user's message.
 *  - an Allow / Deny ask (sending, posting, spending): Send it / Make changes / Don't send.
 */
import { useRef, useState } from 'react'
import { Check, Minus, X } from 'lucide-react'
import { dotIdOfChat, type SetupCard } from '@shared/dots'
import { billsKey } from '@shared/providers'
import { Button } from '../../components/settings/ui'
import { useController } from '../../state/controller'
import type { Chat, TimelineItem } from '../../types'
import { useOpenExtensions } from '../connectors/route'
import { ChoiceCard, type ChoicePick } from './ChoiceCard'
import { approvalChoice, pickedOf, setupChoice, setupSummaryLine, type Choice } from './choices'
import { DotAppTile } from './parts'
import { appIdOf, appName } from './real'
import { DotModelMenu } from './DotModelPicker'
import { dotsAreRemote } from './remote'
import { dotsApi, realDot, sendToDot } from './store'

type Item = Extract<TimelineItem, { kind: 'dot-setup' }>
type Approval = Extract<TimelineItem, { kind: 'approval' }>

export function DotSetupItem({ chat, item }: { chat: Chat; item: Item }) {
  const dotId = dotIdOfChat(chat.id)
  const cards = item.proposal.cards
  // Once every open card is answered and the dot's turn is over, DotsBridge tells it every answer
  // in one message (store.ts reportSetupAnswers), also when the user answered on the user's phone.
  if (!dotId) return null
  const current = cards.findIndex((_, i) => item.answers?.[i] === undefined)
  return (
    <div className="flex max-w-[640px] flex-col gap-[6px]" data-dot-setup={item.id}>
      {cards.map((c, i) => {
        if (current >= 0 && i > current) return null
        const answer = item.answers?.[i]
        return <SetupQuestion key={i} chat={chat} item={item} index={i} card={c} dotId={dotId} answer={answer} />
      })}
    </div>
  )
}

/** An answered card, folded to one line (a connected app is a small "Gmail · Added" card). */
function Folded({ card, answer }: { card: SetupCard; answer: string | undefined }) {
  const openExtensions = useOpenExtensions()
  if (card.kind === 'app' && answer === 'yes') {
    const id = appIdOf(card.app)
    return (
      <div className="flex w-fit items-center gap-[10px] rounded-[14px] bg-ink/[0.06] py-[8px] pr-[18px] pl-[9px]" data-dot-folded="app" data-answer="yes" data-dot-app-added>
        {appName(id) !== id ? <DotAppTile app={id} size={30} /> : <span className="grid h-[30px] w-[30px] place-items-center rounded-[8px] bg-ink/[0.06] text-[13px] text-fg2">{card.app.slice(0, 1).toUpperCase()}</span>}
        <span className="flex flex-col">
          <span className="text-[13.5px] leading-[18px] font-medium text-fg">{appName(id)}</span>
          <span className="flex items-center gap-[3px] text-[12px] leading-[16px] text-action">
            Added
            <Check size={12} strokeWidth={2} />
          </span>
        </span>
      </div>
    )
  }
  const yes = answer === 'yes' || card.kind === 'question'
  return (
    <div className="flex min-h-[26px] items-center gap-[8px] px-[8px] text-[13px] text-fg3" data-dot-folded={card.kind} data-answer={answer ?? ''}>
      {yes ? <Check size={14} strokeWidth={1.8} className="shrink-0 text-fg2" /> : <Minus size={14} strokeWidth={1.8} className="shrink-0 text-fg4" />}
      <span className="min-w-0 truncate">{setupSummaryLine(card, answer)}</span>
      {answer === 'missing' && (
        <Button tone="ghost" className="h-[24px] px-[8px]" onClick={() => openExtensions('mcp', 'browse')} data-dot-add-app>
          Add it
        </Button>
      )}
    </div>
  )
}

function SetupQuestion({ chat, item, index, card, dotId, answer: saved }: { chat: Chat; item: Item; index: number; card: SetupCard; dotId: string; answer?: string }) {
  const ctl = useController()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [picking, setPicking] = useState(false)
  const anchor = useRef<HTMLSpanElement | null>(null)
  const name = realDot(dotId)?.name ?? 'It'
  // The user's yes on a card that says so is the user's yes for the key (never while the Dots run on the dots computer).
  const bills = card.kind === 'ai' && card.brain === 'deepseek' && !dotsAreRemote() && billsKey(ctl.brains, card.model)
  const choice = setupChoice(card, name, bills)
  const total = item.proposal.cards.length
  const answer = (a: string, sent = false) => ctl.dispatch({ type: 'chat/dot-setup-answer', id: chat.id, itemId: item.id, index, answer: a, ...(sent ? { sent } : {}) })
  const apply = async (c: SetupCard, keyModel?: string) => {
    const api = dotsApi()
    if (!api) return
    setBusy(true)
    setProblem('')
    try {
      const r = await api.apply({ dotId, card: c, ...(keyModel ? { keyModel } : {}) })
      answer(r.missing ? 'missing' : 'yes')
    } catch (err) {
      setProblem(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err))
    } finally {
      setBusy(false)
    }
  }
  const onDone = ({ index: i, text }: ChoicePick) => {
    const opt = choice.options[i]
    if (!opt) {
      // Something else: a question's answer goes to the dot now; on a setup card it is told with the rest.
      if (card.kind === 'question') {
        answer(text!, true)
        sendToDot(dotId, text!)
      } else answer(`say:${text}`)
      return
    }
    const act = opt.act
    if (act.do === 'say') {
      answer(act.text, true)
      sendToDot(dotId, act.text)
    } else if (act.do === 'yes') void apply(act.card ?? card, bills && card.kind === 'ai' ? card.model : undefined)
    else if (act.do === 'no') answer('no')
    else if (act.do === 'pick-model') setPicking(true)
  }
  return (
    <>
      <ChoiceCard
        choice={choice}
        {...(total > 1 ? { step: `${index + 1} of ${total}` } : {})}
        busy={busy}
        problem={problem}
        onDone={onDone}
        extra={card.kind === 'ai' ? <span ref={anchor} /> : undefined}
        data={{ 'data-dot-choice': card.kind, 'data-answer': saved ?? 'waiting' }}
        {...(saved !== undefined ? { answered: pickedOf(choice, saved) } : {})}
        // An added app stays Helm's small "Gmail · Added" tile; every other card folds to its picked row, the way Soft's do.
        {...((card.kind === 'app' && saved === 'yes') || saved === 'missing' ? { line: <Folded card={card} answer={saved} /> } : {})}
      />
      {card.kind === 'ai' && (
        <DotModelMenu open={picking} onClose={() => setPicking(false)} anchor={anchor}
          value={{ brain: card.brain, model: card.model, effort: realDot(dotId)?.effort || 'medium' }}
          onPick={(ai) => {
            setPicking(false)
            if (ai.effort !== (realDot(dotId)?.effort || 'medium')) void dotsApi()?.update({ id: dotId, effort: ai.effort }).catch(() => undefined)
            void apply({ kind: 'ai', brain: ai.brain, model: ai.model, why: card.why }, ai.keyModel)
          }}
        />
      )}
    </>
  )
}

/**
 * A dot's Allow / Deny ask in its chat: Send it / Make changes / Don't send. One card from asking to answered: the
 * row he clicked stays marked while the card closes (AnswerFold) into one quiet line, "Sent" / "Not sent". Reduce motion: the line at once.
 */
export function DotApproval({ chat, item }: { chat: Chat; item: Approval }) {
  const { respond } = useController()
  const dotId = dotIdOfChat(chat.id)
  const choice = approvalChoice(item)
  // What the user clicked, before main's answer comes back (the card answers at once on screen).
  const [chosen, setChosen] = useState<number | null>(null)
  const onDone = ({ index, text }: ChoicePick) => {
    const act = choice.options[index]?.act
    if (!act || chosen !== null) return
    setChosen(index)
    if (act.do === 'allow') return respond(chat.id, item.id, true)
    respond(chat.id, item.id, false)
    // "Make changes": the user's words go to the dot (they run once its turn is over).
    if (act.do === 'change' && text && dotId) sendToDot(dotId, `(Not done: "${item.title}") ${text}`)
  }
  const answered = item.state !== 'waiting' || chosen !== null
  const index = chosen ?? choice.options.findIndex((o) => o.act.do === (item.state === 'allowed' ? 'allow' : 'deny'))
  const picked = choice.options[index]!
  return (
    <div data-dot-approval-wrap={item.id}>
      <ChoiceCard choice={choice} onDone={onDone} data={{ 'data-dot-approval': item.id, ...(answered ? {} : { 'data-approval': 'waiting' }) }}
        {...(answered ? {
          answered: { index, label: picked.label },
          line: <AnsweredLine words={answeredWords(choice, picked.act.do)} allowed={picked.act.do === 'allow'} title={item.title} state={item.state} />
        } : {})} />
    </div>
  )
}

/** "Sent" / "Not sent" / "Changes asked" (Post it -> "Posted", Pay -> "Paid", Allow it -> "Allowed"). */
export function answeredWords(choice: Choice, act: string | undefined): string {
  const yes = choice.options[0]?.label ?? 'Allow it'
  if (act === 'allow') return yes === 'Send it' ? 'Sent' : yes === 'Post it' ? 'Posted' : yes === 'Pay' ? 'Paid' : 'Allowed'
  if (act === 'change') return 'Changes asked'
  return yes === 'Send it' ? 'Not sent' : yes === 'Post it' ? 'Not posted' : yes === 'Pay' ? 'Not paid' : 'Not allowed'
}

function AnsweredLine({ words, allowed, title, state }: { words: string; allowed: boolean; title: string; state: string }) {
  return (
    <div className="flex items-center gap-[8px] px-[2px] text-[13px] text-fg3" data-approval={state} data-dot-approval-line>
      {allowed ? <Check size={15} className="shrink-0" /> : <X size={15} className="shrink-0" />}
      <span className="shrink-0 font-medium text-fg2">{words}</span>
      <span className="truncate">{title}</span>
    </div>
  )
}
