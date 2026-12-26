/**
 * The sections layout's new-chat home shows the home card, the greeting and the composer.
 * Sending glides the composer to the bottom of the new chat (Composer.tsx, homeLaunch). A chat in
 * a project starts from that project's + in the sidebar.
 */
import { EDITION } from '@shared/edition'
import { HOME_EXAMPLES, homeHint } from '../composer/ComposerHint'
import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { modelOption } from '@shared/models'
import { nothingConnected } from '@shared/start-model'
import { useController } from '../../state/controller'
import { Composer, ComposerFooter, HOME_MODEL_MENU_EVENT } from '../Composer'
import { HomeCard } from './HomeCard'
import { homeGreetings, homeHeadline } from '../../lib/home-headline'
import { workspaceLook } from '../../lib/workspace-look'
import { usePane } from '../../state/pane-context'

const greet = () => homeHeadline(new Date(), Math.random())

/** One greeting for as long as the home is open. A window closed at night and shown in the morning opens it again. */
function useHeadline(): string {
  const fixed = (globalThis as { __helmHeadline?: string }).__helmHeadline
  const [headline, setHeadline] = useState(() => fixed ?? greet())
  useEffect(() => {
    if (fixed) return
    const shown = () => {
      if (!document.hidden) setHeadline((line) => (homeGreetings(new Date()).includes(line) ? line : greet()))
    }
    document.addEventListener('visibilitychange', shown)
    return () => document.removeEventListener('visibilitychange', shown)
  }, [fixed])
  return headline
}

export function SectionsHome() {
  const { state, activeProject, brains } = useController()
  const pane = usePane()
  const headline = useHeadline()
  const workspace = workspaceLook(state.settings.appearance) && !pane?.multi
  const modelRef = useRef<HTMLButtonElement | null>(null)
  const brain = state.draft.brain
  const model = modelOption(brain, state.settings.models[brain]?.model ?? '')
  const noModel = nothingConnected(brains, state.settings.general.startModel, brain)

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-codex-home data-sections-home data-workspace-home={workspace || undefined}>
      {/* Centred a little above the middle; no entrance fade (one frame). */}
      <div className="desktop-chat-column flex min-h-0 flex-1 flex-col justify-center pb-[8vh]" style={{ ['--desktop-column-max' as string]: workspace ? '768px' : '760px' }} data-home-column>
        <div data-home-intro>
          <HomeCard />
          {workspace ? (
            <>
              <h1 className="text-center text-fg" data-home-title>{headline}</h1>
              <p className="text-center text-fg3" data-home-subtitle>
                {!noModel && 'Working with'}
                <button ref={modelRef} type="button" aria-haspopup="menu" onClick={() => window.dispatchEvent(new Event(HOME_MODEL_MENU_EVENT))} data-home-model>
                  <span className="max-w-[320px] truncate">{noModel ? 'Connect a model' : model.label}</span>
                  {!noModel && <ChevronDown size={16} strokeWidth={1.5} aria-hidden />}
                </button>
              </p>
            </>
          ) : (
            <h1 className="mt-[16px] text-center text-[28px] leading-[36px] font-semibold tracking-[-0.015em] text-fg" data-home-hero>
              {headline}
            </h1>
          )}
        </div>
        <div className="mt-[26px]" data-home-composer>
          <Composer key={`draft-${activeProject?.id ?? 'none'}`} chatId={null} brain={state.draft.brain} access={state.draft.access} running={false} placeholder={homeHint(EDITION.name)} examples={HOME_EXAMPLES} autoFocus {...(workspace ? { modelAnchor: modelRef } : {})} />
        </div>
        {workspace && <ComposerFooter chat={null} />}
      </div>
    </div>
  )
}
