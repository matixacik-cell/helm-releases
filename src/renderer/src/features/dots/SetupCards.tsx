/**
 * A new dot's setup, in its chat (setup.ts has the script): the cards of the step it is on,
 * right under its message. Step 1 is a question with suggested answers; the rest are one-press cards: Connect Stripe?
 * / Run Mondays at 9:00? / Run on Claude Sonnet 5.5?, each with its way out (Not now / Change). An answered card
 * stays in place, quiet, until the dot moves on; a yes shows in the side panel at once.
 */
import { useRef, useState } from 'react'
import { BRAINS } from '@shared/engine'
import { BRAIN_READY, modelOption } from '@shared/models'
import { openSubscriptionSetting } from '../../components/settings/ProviderSettings'
import { ModelPicker, ModelPickerMenu } from '../../components/ModelPicker'
import { useController } from '../../state/controller'
import { DOT_APPS, type Dot } from './data'
import { SCHEDULE_CHOICES, SETUP_STEPS, cardsOf, type SetupCard } from './setup'
import { answerCard, answerJob, changeDotModel, changeSchedule } from './store'
import { ChoiceCard } from './ChoiceCard'
import { pickedOf, type Choice } from './choices'

const STEP_NAME = ['Its job', 'Apps it needs', 'When it runs', 'Its AI']

export function SetupCards({ dot }: { dot: Dot }) {
  const setup = dot.setup
  if (!setup || setup.step >= SETUP_STEPS) return null
  const cards = cardsOf(setup.step, setup)
  return (
    <div key={setup.step} className="card-enter mt-[14px] flex max-w-[453px] flex-col gap-[8px]" data-dot-setup-step={setup.step}>
      <div className="flex items-center gap-[6px] px-[4px] text-[11px] text-[var(--soft-label)]">
        <span className="text-fg3">{STEP_NAME[setup.step]}</span>
        <span>·</span>
        <span className="tabular-nums">
          {setup.step + 1} of {SETUP_STEPS}
        </span>
      </div>
      {cards.map((c) => (c.kind === 'question' ? <QuestionCard key={c.id} dot={dot} card={c} /> : <ConfirmCard key={c.id} dot={dot} card={c} />))}
    </div>
  )
}

/** Its first question, on the card (ChoiceCard): one click answers, then it folds to the answer. */
function QuestionCard({ dot, card }: { dot: Dot; card: Extract<SetupCard, { kind: 'question' }> }) {
  const answered = dot.setup?.job
  const choice: Choice = { title: card.title, options: card.options.map((o) => ({ label: o, act: { do: 'say', text: o } })), other: true }
  return (
    <ChoiceCard
      choice={choice}
      onDone={({ index, text }) => {
        const said = card.options[index] ?? text?.trim()
        if (said) answerJob(dot.id, said)
      }}
      data={{ 'data-dot-question': '' }}
      {...(answered !== undefined ? { answered: pickedOf(choice, answered) } : {})}
    />
  )
}

/**
 * The one-press cards (Connect Stripe? / Run Mondays at 9:00? / Run on Claude Sonnet 5.5?), on
 * the lettered card too: one click answers and it folds to the answer. A schedule's other
 * times are rows of their own; "Choose another AI" opens the model picker beside the card.
 */
function ConfirmCard({ dot, card }: { dot: Dot; card: Exclude<SetupCard, { kind: 'question' }> }) {
  const ctl = useController()
  const answer = dot.setup?.answers[card.id]
  const [changing, setChanging] = useState(false)
  const anchor = useRef<HTMLSpanElement | null>(null)
  let choice: Choice
  if (card.kind === 'app') {
    const a = DOT_APPS.find((x) => x.id === card.app)!
    choice = { title: `Connect ${a.name}?`, preview: card.why, options: [{ label: `Connect ${a.name}`, act: { do: 'yes' } }, { label: 'Not now', act: { do: 'no' } }], other: false }
  } else if (card.kind === 'trigger' && card.change) {
    const now = dot.setup?.schedule
    choice = {
      title: card.ask,
      preview: card.why,
      options: [{ label: 'Yes, run then', act: { do: 'yes' } }, ...SCHEDULE_CHOICES.filter((c) => c !== now).map((c) => ({ label: c, act: { do: 'say' as const, text: c } }))],
      other: false
    }
  } else if (card.kind === 'trigger') {
    choice = { title: card.ask, preview: card.why, options: [{ label: 'Yes, watch for them', act: { do: 'yes' } }, { label: 'Not now', act: { do: 'no' } }], other: false }
  } else {
    choice = { title: `Run on ${dot.modelLabel}?`, preview: card.why, options: [{ label: `Keep ${dot.modelLabel}`, hint: 'Suggested', act: { do: 'yes' } }, { label: 'Choose another AI', act: { do: 'pick-model' } }], other: false }
  }
  const onDone = ({ index }: { index: number }) => {
    const act = choice.options[index]?.act
    if (!act) return
    if (act.do === 'pick-model') return setChanging(true)
    if (act.do === 'say') changeSchedule(dot.id, act.text)
    answerCard(dot.id, card.id, act.do === 'no' ? 'no' : 'yes')
  }
  return (
    <>
      <ChoiceCard
        choice={choice}
        onDone={onDone}
        data={{ 'data-dot-confirm': card.id, 'data-answer': answer ?? 'waiting' }}
        {...(card.kind === 'ai' ? { extra: <span ref={anchor} /> } : {})}
        {...(answer !== undefined ? { answered: pickedOf(choice, answer) } : {})}
      />
      {card.kind === 'ai' && (
        <ModelPickerMenu open={changing} onClose={() => setChanging(false)} anchor={anchor} align="start">
          <ModelPicker excludePersonalKeys
            brain={dot.brain}
            choice={{ model: dot.model, effort: 'medium' }}
            brains={BRAINS.filter((b) => BRAIN_READY[b.id] || b.id === dot.brain).map((b) => b.id)}
            onPick={(b, m) => {
              changeDotModel(dot.id, b, m, modelOption(b, m).label)
              setChanging(false)
              answerCard(dot.id, card.id, 'yes')
            }}
            onSettings={(target) => {
              setChanging(false)
              openSubscriptionSetting(ctl, target)
            }}
          />
        </ModelPickerMenu>
      )}
    </>
  )
}
