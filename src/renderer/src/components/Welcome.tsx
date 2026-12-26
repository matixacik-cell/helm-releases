/**
 * The New Task home: the composer front and centre, ready to type. No folder
 * needed: without one, Helm makes the task its own folder on the first send.
 * The folder chip under the composer picks a project instead.
 */
import { EDITION } from '@shared/edition'
import { HOME_EXAMPLES, homeHint } from './composer/ComposerHint'
import { useController } from '../state/controller'
import { Composer, ComposerFooter } from './Composer'
import { COLUMN } from './ChatView'
import { cx } from './ui/cx'
import { AppMark } from './ui/EditionBrand'
import { Accent } from './ui/Accent'
import { usePane } from '../state/pane-context'
import { CodexHome } from './codex/Home'

export function NewTask() {
  const { state } = useController()
  if (state.settings.appearance.layout === 'codex') return <CodexHome />
  return <ClassicNewTask />
}

function ClassicNewTask() {
  const { activeProject, state } = useController()
  // No entrance fade: New chat paints its final layout in one frame (the fade read as the window changing several times; New site and split panes were already instant).
  const pane = usePane()
  return (
    <div className={cx('flex min-h-0 flex-1 flex-col justify-center', pane?.multi ? 'pb-[24px]' : 'pb-[10vh]')}>
      <div className={COLUMN}>
        <div className="mb-[14px] flex justify-center text-fg" data-home-logo>
          <AppMark size={34} />
        </div>
        <h1 className="mb-[20px] text-center font-display text-[22px] font-semibold tracking-[-0.015em] text-fg">
          {activeProject ? (
            <>
              What should we do in <Accent where="title">{activeProject.name}</Accent>?
            </>
          ) : (
            <>
              What should we <Accent where="title">build</Accent>?
            </>
          )}
        </h1>
        <Composer
          key={`draft-${activeProject?.id ?? 'none'}`}
          chatId={null}
          brain={state.draft.brain}
          access={state.draft.access}
          running={false}
          placeholder={homeHint(EDITION.name)}
          examples={HOME_EXAMPLES}
          autoFocus
        />
        <ComposerFooter chat={null} />
      </div>
    </div>
  )
}
