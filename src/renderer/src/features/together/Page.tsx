/**
 * Together: work on a project with a friend, each on their own Helm. From the top: who you
 * are and whether the live channel is reachable; how it works (until something is shared);
 * every workspace with its readiness and a one-click Share; then the shared projects as
 * cards (avatars, what each Helm does, sync in plain words, Sync now, Leave). Share a project /
 * Join with a code live in the header only.
 *
 * Draws from the cached state at once; main pushes changes. Rows and cards reserve
 * their height, so nothing jumps when readiness or presence arrives.
 */
import { useEffect, useRef, useState } from 'react'
import { ChevronRight, CloudUpload, Copy, FolderPlus, FolderGit2, FolderOpen, KeyRound, Link2, LogOut, MoreHorizontal, RefreshCw, Search, Unlink, UsersRound } from 'lucide-react'
import { useAreaSidebar } from '../../components/codex/AreaSidebar'
import { PageBar, PageTitle, useWorkspacePages } from '../PageFrame'
import { FeatureEmpty } from '../FeatureShell'
import { useFriendChats } from '../friend-chat/store'
import { friendLook } from '../friend-chat/people'
import { TogetherAreaNav, useTogetherArea } from './AreaNav'
import { initialOf, type SharedProject } from '@shared/together'
import { projectFromPath, useController } from '../../state/controller'
import type { Project } from '../../types'
import { Accent } from '../../components/ui/Accent'
import { Tooltip } from '../../components/ui/Tooltip'
import { IconButton } from '../../components/ui/IconButton'
import { Menu, MenuItem } from '../../components/ui/Menu'
import { cx } from '../../components/ui/cx'
import { fileManager } from '../../lib/platform'
import { Avatar, AvatarsRow, DotBall, useNow } from '../../components/together/Avatars'
import { AvatarPickerSheet } from '../../components/together/AvatarPicker'
import { avatarPeople } from '../../components/together/people'
import { ActivityLines } from '../../components/together/ActivityLine'
import { SyncNotice } from '../../components/together/SyncNotice'
import { WorkspaceGlyph } from '../../components/WorkspaceIcon'
import { friendlyPath } from '../sites/api'
import { FEATURE_INFO } from '../nav'
import { leaveProject, renewCode, resolveConflict, syncNow, useTogether, useTogetherLive } from './api'
import { PickShareSheet } from './Sheets'
import { openJoinSheet, openShareSheet } from '../../components/together/store'
import { PEOPLE_ONLY_WORDS, projectName, shortCode, syncWords } from './sync'
import { channelWords, codeTag, codeWindowWords, HOW_STEPS, needsGithub, readinessLine, showSteps, visibleWorkspaces, WORKSPACE_LIMIT, type DotTone } from './page-model'

const PRIMARY =
  'tg-raise no-drag inline-flex h-[32px] shrink-0 items-center gap-[7px] rounded-[9px] bg-action px-[13px] text-[13px] font-medium text-action-ink hover:bg-action-hi active:bg-press'
const SECONDARY =
  'tg-raise no-drag inline-flex h-[32px] shrink-0 items-center gap-[7px] rounded-[9px] border border-line2 bg-btn px-[13px] text-[13px] text-fg disabled:opacity-55'
const SMALL = 'h-[30px] px-[11px] text-[12.5px]'
const QUIET = 'inline-flex h-[30px] shrink-0 items-center gap-[6px] rounded-[9px] px-[9px] text-[12.5px] text-fg3 hover:text-fg'
const CARD = 'tg-raise rounded-[14px] border border-line2 bg-raised'
const HEADING = 'px-[8px] text-[13px] leading-[18px] font-medium text-fg2'
const TILE = 'grid h-[36px] w-[36px] shrink-0 place-items-center rounded-[10px] border border-line2 bg-tile text-fg2'

export default function TogetherPage() {
  const t = useTogether()
  const ctl = useController()
  // true = the header's Share; a path = a row that first needs a GitHub repo.
  const [picking, setPicking] = useState<boolean | string>(false)
  // The first time Together opens, offer the character picker once.
  const [pickAvatar, setPickAvatar] = useState(false)
  useEffect(() => {
    if (!ctl.state.settings.profile.avatarPrompted) setPickAvatar(true)
  }, [ctl.state.settings.profile.avatarPrompted])
  const codex = useAreaSidebar()
  const workspace = useWorkspacePages()
  const area = useTogetherArea()
  const { links, friends } = useFriendChats()
  const q = area.query.trim().toLowerCase()
  const people = [...new Map([...friends, ...links].map((person) => [person.id, person])).values()].filter((p) => !q || p.name.toLowerCase().includes(q))
  const workspaces = ctl.state.projects
  const sharedProjects = t.projects.filter((p) => !q || (ctl.state.projects.find((project) => project.path === p.workspace)?.name ?? projectName(p.workspace)).toLowerCase().includes(q))
  useTogetherLive(workspaces.map((p) => p.path))
  const shared = t.projects.length > 0
  const actions = (
    <>
      <button type="button" className={SECONDARY} onClick={() => openJoinSheet('')} data-join-open data-area-button>
        <KeyRound size={15} strokeWidth={1.5} />
        Join with a code
      </button>
      <button type="button" className={PRIMARY} onClick={() => setPicking(true)} data-share-open data-area-button>
        <Link2 size={15} strokeWidth={1.75} />
        Share a project
      </button>
    </>
  )
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-page="together">
      <TogetherAreaNav {...area} />
      {workspace ? <PageBar>{actions}</PageBar> : <div className="drag caption-pad h-[40px] shrink-0" />}
      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div data-area-column className="settings-page @container mx-auto w-full max-w-[1040px] px-[32px] pt-[10px] pb-[72px]">
          {workspace ? (
            <>
              <PageTitle title={FEATURE_INFO.together.title} text="Build a project with a friend. Tinihero keeps the code in sync." />
              {showSteps(t.projects.length) && <div className="-mt-[16px]"><HowSteps /></div>}
            </>
          ) : <div className="flex flex-wrap items-start justify-between gap-[16px] px-[8px]">
            <div className="min-w-0 flex-1 basis-[320px]">
              <h1 className="font-display text-[24px] leading-[32px] font-medium tracking-[-0.015em] text-fg">
                {codex ? (area.view === 'friends' ? 'Friends' : 'Together') : <Accent where="title">{FEATURE_INFO.together.title}</Accent>}
              </h1>
              <p className="mt-[6px] max-w-[620px] text-[13px] leading-[20px] text-fg3">
                {codex ? 'Share a project and see what your friends are working on.' : 'Build a project with a friend. Each of you uses your own Tinihero; Tinihero keeps the code in sync and shows who is doing what.'}
              </p>
              {!codex && showSteps(t.projects.length) && <HowSteps />}
            </div>
            <div className="mt-[2px] flex shrink-0 items-center gap-[8px]">{actions}</div>
          </div>}

          {t.error && <p className="mt-[14px] px-[8px] text-[12.5px] text-err">{t.error}</p>}

          {codex && (
            <div className="area-toolbar">
              <label className="area-search">
                <Search size={17} />
                <input value={area.query} onChange={(e) => area.setQuery(e.target.value)} aria-label="Search projects or friends" placeholder={area.view === 'friends' ? 'Search friends' : 'Search projects'} />
              </label>
            </div>
          )}
          {codex && area.view === 'friends' ? (
            people.length ? <div className="area-grid mt-[24px]">
              {people.map((person) => {
                const appearances = links.filter((link) => link.id === person.id)
                const live = appearances.find((p) => p.online)
                return (
                  <article key={person.id} data-area-card className={cx(CARD, 'flex items-center gap-[14px] p-[16px]')}>
                    <DotBall size={38} color={friendLook(t.projects, appearances[0]?.workspace ?? '', person.id).color} live={false} />
                    <div className="min-w-0">
                      <h3 className="truncate font-medium text-fg">{person.name}</h3>
                      <p className="mt-1 text-fg3">{live ? 'Online' : 'Offline'}</p>
                    </div>
                  </article>
                )
              })}
            </div> : <FeatureEmpty icon={UsersRound} title={q ? 'No matching friends' : 'No friends here yet'} text={q ? 'Try another name.' : 'Share a project or join one to build with a friend.'} action={<button type="button" className={PRIMARY} onClick={() => setPicking(true)}>Share a project</button>} />
          ) : <>
          <YouCard />
          <YourProjects onGithub={setPicking} query={codex ? q : ''} />

          {shared && (!codex || sharedProjects.length > 0) && (
            <section className="mt-[24px]" data-shared-section>
              <h2 className={HEADING}>Shared projects</h2>
              <div className={cx("mt-[8px] gap-[12px]", codex ? "area-grid" : "flex flex-col")} data-shared-list>
                {(codex ? sharedProjects : t.projects).map((p) => (
                  <ProjectCard key={p.workspace} project={p} />
                ))}
              </div>
            </section>
          )}
          </>}
        </div>
      </div>
      {picking !== false && <PickShareSheet {...(typeof picking === 'string' ? { start: picking } : {})} onClose={() => setPicking(false)} />}
      {pickAvatar && <AvatarPickerSheet onClose={() => setPickAvatar(false)} />}
    </div>
  )
}

const DOT: Record<DotTone, string> = { ok: 'fill-success', warn: 'fill-amber', off: 'fill-fg4' }

function YouCard() {
  const ctl = useController()
  const t = useTogether()
  const now = useNow(60_000)
  const profile = ctl.state.settings.profile
  const name = profile.name.trim() || 'You'
  const words = channelWords(t.channel)
  const person = avatarPeople([{ id: t.meId || 'me', name, initial: initialOf(name), me: true, working: false, activity: '', at: now, ...(profile.avatarColor ? { color: profile.avatarColor } : {}), ...(profile.avatarShape ? { shape: profile.avatarShape } : {}), ...(profile.avatarBody ? { body: profile.avatarBody } : {}), ...(profile.avatarCharacter ? { character: profile.avatarCharacter } : {}) }])[0]!
  return (
    <section className={cx(CARD, 'mt-[20px] flex min-h-[62px] items-center gap-[12px] px-[16px] py-[10px]')} aria-label="You" data-you-card data-channel={t.channel ?? 'unknown'}>
      <Avatar person={person} size={36} now={now} tabbable={false} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px] leading-[19px] font-medium text-fg" data-you-name>
          {name}
        </div>
        <div className="flex min-w-0 items-center gap-[7px] text-[12.5px] leading-[18px] text-fg3">
          <svg viewBox="0 0 8 8" width={7} height={7} className="shrink-0" aria-hidden>
            <circle cx="4" cy="4" r="4" className={DOT[words.tone]} />
          </svg>
          <span className="truncate" data-channel-words>
            {words.text}
          </span>
          {t.channel === 'not-set-up' && <span className="truncate text-fg4">Share and Join still work, but you will not see each other live.</span>}
        </div>
      </div>
    </section>
  )
}

/** One quiet line, no boxes: hover a step for its sentence. */
function HowSteps() {
  return (
    <ol className="mt-[12px] flex flex-wrap items-center gap-x-[10px] gap-y-[4px]" aria-label="How it works" data-how-steps>
      {HOW_STEPS.map((s, i) => (
        <li key={s.title} className="flex items-center gap-[10px]">
          {i > 0 && <ChevronRight size={13} strokeWidth={1.5} className="text-fg4" aria-hidden />}
          <Tooltip label={s.text} delay={150}>
            <span className="inline-flex cursor-default items-center gap-[7px] rounded-[6px] text-[12.5px] leading-[18px] text-fg2 hover:text-fg" tabIndex={0} data-how-step={i + 1}>
              <span className="grid h-[16px] w-[16px] place-items-center rounded-[50%] border border-line3 text-[10px] leading-none text-fg4 tabular-nums">{i + 1}</span>
              {s.title}
            </span>
          </Tooltip>
        </li>
      ))}
    </ol>
  )
}

function YourProjects({ onGithub, query }: { onGithub: (workspace: string) => void; query: string }) {
  const ctl = useController()
  const t = useTogether()
  const [expanded, setExpanded] = useState(false)
  const projects = ctl.state.projects.filter((p) => !query || p.name.toLowerCase().includes(query))
  const sharedDirs = new Set(t.projects.map((p) => p.workspace))
  const rows = visibleWorkspaces(projects, sharedDirs, expanded)
  return (
    <section className="mt-[24px]" data-your-projects>
      <h2 className={HEADING}>Your projects</h2>
      {query && !projects.length ? <p className="px-[8px] py-[14px] text-fg3">No matching projects.</p> : projects.length === 0 ? (
        <div className={cx(CARD, 'mt-[8px] flex items-center justify-between gap-[16px] px-[16px] py-[14px]')} data-no-workspaces>
          <p className="text-[13px] leading-[20px] text-fg3">Add the folder of the project you want to work on together.</p>
          <button type="button" className={cx(SECONDARY, SMALL)} onClick={() => void ctl.chooseFolder({ stay: true })} data-add-project>
            <FolderPlus size={14} strokeWidth={1.5} />
            Add a project folder
          </button>
        </div>
      ) : (
        <div className={cx(CARD, 'mt-[8px] divide-y divide-line overflow-hidden')}>
          {rows.map((p) => (
            <WorkspaceRow key={p.id} project={p} shared={t.projects.find((s) => s.workspace === p.path) ?? null} onGithub={() => onGithub(p.path)} />
          ))}
          {!expanded && projects.length > rows.length && (
            <button type="button" onClick={() => setExpanded(true)} className="flex h-[40px] w-full items-center rounded-[12px] px-[16px] text-[12.5px] text-fg3 hover:text-fg" data-workspaces-more>
              Show all {projects.length} (showing the first {WORKSPACE_LIMIT})
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function WorkspaceRow({ project: p, shared, onGithub }: { project: Project; shared: SharedProject | null; onGithub: () => void }) {
  const ctl = useController()
  const t = useTogether()
  const ready = t.readiness[p.path]
  const line = readinessLine(ready)
  const copy = () => {
    if (!shared) return
    void ctl.host.copyText?.(shared.short ?? shared.code)
    ctl.showToast('Code copied')
  }
  return (
    <div className="sidebar-hover-row sidebar-hover-hold flex min-h-[64px] flex-wrap items-center gap-x-[12px] gap-y-[8px] px-[16px] py-[12px]" data-workspace-row={p.name} data-ready={line.canShare ? '' : undefined}>
      <span className={TILE}>
        <WorkspaceGlyph project={p} size={17} />
      </span>
      <div className="min-w-0 flex-1 basis-[240px]">
        <div className="flex min-w-0 items-center gap-[8px]">
          <span className="truncate text-[13.5px] leading-[19px] font-medium text-fg">{p.name}</span>
          {!shared?.peopleOnly && (
            <span className="shrink-0 rounded-[5px] border border-line2 px-[6px] py-[1px] text-[11px] leading-[15px] text-fg3" data-workspace-kind>
              Git project
            </span>
          )}
        </div>
        <p className="mt-[2px] truncate text-[12px] leading-[17px] text-fg4" title={[line.text, line.detail].filter(Boolean).join('. ')} data-readiness>
          <span className={line.tone === 'warn' ? 'text-amber' : undefined}>{line.text}</span>
          {line.detail && <span>. {line.detail}</span>}
        </p>
      </div>
      {shared ? (
        <div className="flex shrink-0 items-center gap-[8px]">
          <span className="text-[12.5px] whitespace-nowrap text-fg2" data-shared-tag>
            Shared · {shared.short ?? codeTag(shared.code)}
          </span>
          <button type="button" className={cx(SECONDARY, SMALL)} onClick={copy} data-copy-code>
            <Copy size={14} strokeWidth={1.5} />
            Copy code
          </button>
          <button
            type="button"
            className={QUIET}
            onClick={() => {
              void leaveProject(p.path)
              ctl.showToast(`Stopped sharing ${p.name}. Your files stay.`)
            }}
            data-stop-sharing
          >
            <Unlink size={14} strokeWidth={1.5} />
            Stop sharing
          </button>
        </div>
      ) : (
        needsGithub(ready) ? (
          <button type="button" className={cx(SECONDARY, SMALL)} onClick={onGithub} data-row-github>
            <CloudUpload size={14} strokeWidth={1.5} />
            Put it on GitHub
          </button>
        ) : (
          <button type="button" className={cx(SECONDARY, SMALL)} disabled={!line.canShare} onClick={() => openShareSheet(p.path)} title={line.canShare ? `Share ${p.name}` : line.detail} data-row-share>
            <Link2 size={14} strokeWidth={1.5} />
            Share
          </button>
        )
      )}
    </div>
  )
}

const TONE: Record<ReturnType<typeof syncWords>['tone'], string> = { quiet: 'text-fg3', busy: 'text-fg2', warn: 'text-amber', bad: 'text-err' }

function ProjectCard({ project: p }: { project: SharedProject }) {
  const ctl = useController()
  const now = useNow(5_000)
  const [menu, setMenu] = useState(false)
  // Near the window's bottom the menu opens upward (it never runs off screen).
  const [up, setUp] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const name = projectName(p.workspace)
  const words = syncWords(p, now)
  const window_ = p.repo && !p.peopleOnly ? codeWindowWords(p.addsUntil, now) : null

  const open = () => {
    const existing = ctl.state.projects.find((x) => x.path === p.workspace)
    const project = existing ?? projectFromPath(p.workspace)
    if (!existing) ctl.dispatch({ type: 'project/add', project })
    ctl.setUi({ page: null, pageProject: null, inbox: false })
    ctl.dispatch({ type: 'task/new', projectId: project.id })
  }
  const copyCode = () => {
    void ctl.host.copyText?.(p.short ?? p.code)
    ctl.showToast('Code copied')
  }
  const [renewing, setRenewing] = useState(false)
  const newCode = () => {
    setRenewing(true)
    void renewCode(p.workspace)
      .then((code) => code && ctl.showToast(`New code: ${code}. It adds new people for 24 hours.`))
      .finally(() => setRenewing(false))
  }

  return (
    <article className={cx(CARD, 'p-[16px]')} data-shared-project={name} data-area-card data-people-only={p.peopleOnly ? '' : undefined} aria-label={`Shared project ${name}`}>
      <div className="flex flex-wrap items-start gap-x-[12px] gap-y-[8px]">
        <span className={TILE}>
          {p.peopleOnly ? <UsersRound size={17} strokeWidth={1.5} /> : <FolderGit2 size={17} strokeWidth={1.5} />}
        </span>
        <div className="min-w-0 flex-1 basis-[240px]">
          <div className="flex min-w-0 items-center gap-[8px]">
            <h3 className="truncate text-[14.5px] leading-[20px] font-medium text-fg">{name}</h3>
            {!p.peopleOnly && <span className="shrink-0 rounded-[5px] border border-line2 px-[6px] py-[1px] text-[11px] leading-[15px] text-fg3">Git project</span>}
            <button type="button" onClick={copyCode} title={`Copy the share code (${p.short ?? p.code})`} className="shrink-0 rounded-[5px] px-[5px] font-mono text-[11.5px] text-fg4 hover:text-fg2" data-share-code={p.code}>
              {p.short ?? shortCode(p.code)}
            </button>
          </div>
          <p className="mt-[2px] truncate text-[12px] leading-[17px] text-fg4" title={p.workspace}>
            {friendlyPath(p.workspace, 48)}
            {p.repo ? ` · ${p.repo.replace(/^https:\/\/github\.com\//, '')} (${p.branch})` : ''}
          </p>
          {p.peopleOnly && <p className="mt-[2px] text-[12px] leading-[17px] text-fg4" data-people-only-words>{PEOPLE_ONLY_WORDS}</p>}
          {(window_ || p.note) && (
            <p className="mt-[2px] truncate text-[12px] leading-[17px] text-fg4" data-code-window={window_?.expired ? 'expired' : 'fresh'}>
              {window_ && <span className={window_.expired ? 'text-amber' : undefined}>{window_.text}</span>}
              {p.note && <span data-together-note>{window_ ? ' ' : ''}{p.note}</span>}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-[6px]">
          {window_ && (
            <button type="button" className={cx(SECONDARY, SMALL)} disabled={renewing} onClick={newCode} title="A different code, with 24 fresh hours for new people" data-new-code>
              <KeyRound size={14} strokeWidth={1.5} />
              New code
            </button>
          )}
          <button type="button" className={cx(SECONDARY, SMALL)} onClick={open} data-shared-open>
            <FolderOpen size={14} strokeWidth={1.5} />
            Open
          </button>
          {!p.peopleOnly && (
            <button type="button" className={cx(SECONDARY, SMALL)} disabled={p.sync.state === 'syncing'} onClick={() => void syncNow(p.workspace)} data-sync-now>
              <RefreshCw size={14} strokeWidth={1.5} />
              Sync now
            </button>
          )}
          <IconButton ref={anchor} label="More" size="sm" active={menu} onClick={() => (setUp((anchor.current?.getBoundingClientRect().bottom ?? 0) > window.innerHeight - 180), setMenu((o) => !o))}>
            <MoreHorizontal size={16} strokeWidth={1.5} />
          </IconButton>
          <Menu open={menu} onClose={() => setMenu(false)} anchor={anchor} align="end" side={up ? 'top' : undefined} label={`${name} actions`} width={240}>
            <MenuItem icon={<Copy size={15} strokeWidth={1.5} />} label="Copy the share code" onSelect={() => (setMenu(false), copyCode())} />
            <MenuItem icon={<FolderOpen size={15} strokeWidth={1.5} />} label={`Show in ${fileManager()}`} onSelect={() => (setMenu(false), void ctl.host.openIn?.(p.workspace, 'finder'))} />
          </Menu>
        </div>
      </div>

      <div className="mt-[14px] flex min-h-[46px] flex-wrap items-center gap-x-[14px] gap-y-[8px] border-t border-line pt-[12px]">
        <AvatarsRow people={p.people} size={26} className="min-h-[26px]" />
        <ActivityLines people={p.people} className="min-w-0 flex-1 basis-[200px]" />
        <span className={cx('ml-auto flex shrink-0 items-center gap-[10px] text-[12.5px]', TONE[words.tone])} data-sync-state={p.sync.state}>
          {words.text}
          {words.action?.kind === 'resolve' && (
            <button type="button" onClick={() => void resolveConflict(p.workspace)} className="rounded-[7px] border border-amber/45 px-[9px] py-[3px] text-[12.5px] text-fg" data-resolve>
              {words.action.label}
            </button>
          )}
          {words.action?.kind === 'sync' && (
            <button type="button" onClick={() => void syncNow(p.workspace)} className="text-fg2 underline-offset-2 hover:text-fg hover:underline">
              {words.action.label}
            </button>
          )}
        </span>
        <button
          type="button"
          className={QUIET}
          title="Your files stay; syncing stops"
          onClick={() => {
            void leaveProject(p.workspace)
            ctl.showToast(`Left ${name}. Your files stay.`)
          }}
          data-leave
        >
          <LogOut size={14} strokeWidth={1.5} />
          Leave
        </button>
      </div>

      <SyncNotice project={p} className="mt-[12px]" />
    </article>
  )
}
