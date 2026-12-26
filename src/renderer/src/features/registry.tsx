/**
 * The main area's full pages (Sites / Automations / Knowledge / Skills
 * pages), opened from the sidebar's bottom nav. Each feature lives in
 * `features/<key>/Page.tsx` with a default export; this file finds whichever
 * of them exist at build time (Vite's import.meta.glob) and loads each one
 * lazily. A key whose page file is not there yet gets a tidy placeholder, so
 * the nav works before every feature has landed.
 */
import { DOTS_ENABLED } from '@shared/edition'
import { Component, lazy, Suspense, useMemo, type ComponentType, type ErrorInfo, type ReactNode } from 'react'
import { WORKSPACE_PAGES, type FeatureKey } from './keys'
import { useController } from '../state/controller'
import { useOpenPage } from './open'
import { WorkspaceGlyph } from '../components/WorkspaceIcon'
import { Button } from '../components/settings/ui'
import type { Project } from '../types'
import { FEATURE_INFO } from './nav'
import { FeatureShell, FeatureEmpty } from './FeatureShell'

/**
 * Props every page gets. Per-workspace pages (WORKSPACE_PAGES: Repo Wiki) always
 * get a workspace; the others get null.
 */
export interface FeaturePageProps {
  projectId: string | null
  project: Project | null
}

type PageModule = { default: ComponentType<FeaturePageProps> }

/** Every `./<key>/Page.tsx` that exists, as a loader (nothing is loaded until it is opened). */
const LOADERS = import.meta.glob<PageModule>('./*/Page.tsx')

function loaderFor(key: FeatureKey): (() => Promise<PageModule>) | null {
  if (!DOTS_ENABLED && key === 'dots') return null
  return LOADERS[`./${key}/Page.tsx`] ?? null
}

/** Is this feature's page built (true) or still the placeholder (false)? */
export function hasFeaturePage(key: FeatureKey): boolean {
  return loaderFor(key) !== null
}

/** Pages whose module is already loaded: drawn directly, with no Suspense placeholder. */
const ready = new Map<FeatureKey, ComponentType<FeaturePageProps>>()
const cache = new Map<FeatureKey, ComponentType<FeaturePageProps>>()
function pageFor(key: FeatureKey): ComponentType<FeaturePageProps> | null {
  const load = loaderFor(key)
  if (!load) return null
  const loaded = ready.get(key)
  if (loaded) return loaded
  let page = cache.get(key)
  if (!page) {
    page = lazy(() =>
      load().then((m) => {
        ready.set(key, m.default)
        return m
      })
    )
    cache.set(key, page)
  }
  return page
}

/**
 * Load every page's code while Helm is idle after startup, so the first open of
 * Automations, Sites, Knowledge... draws at once (no blank frame while the
 * module loads). Safe to call more than once.
 */
export async function preloadFeaturePages(): Promise<void> {
  await Promise.all(Object.entries(LOADERS).map(async ([path, load]) => {
    const key = /^\.\/([^/]+)\/Page\.tsx$/.exec(path)?.[1] as FeatureKey | undefined
    if (!key || ready.has(key) || (!DOTS_ENABLED && key === 'dots')) return
    await load()
      .then((m) => void ready.set(key, m.default))
      .catch(() => undefined)
  }))
}

/** The page for `key`, or its placeholder. Re-mounts (and re-animates) per key. */
export function FeaturePage({ featureKey, projectId }: { featureKey: FeatureKey; projectId: string | null }) {
  const { state } = useController()
  const Page = useMemo(() => pageFor(featureKey), [featureKey])
  const project = projectId ? (state.projects.find((p) => p.id === projectId) ?? null) : null
  const needsWorkspace = WORKSPACE_PAGES.includes(featureKey) && !project
  return (
    <main className="flex h-full min-w-0 flex-1 flex-col" aria-label={FEATURE_INFO[featureKey].title} data-feature-page={featureKey} key={`${featureKey}:${projectId ?? ''}`}>
      {needsWorkspace ? (
        <WorkspaceChooser featureKey={featureKey} />
      ) : Page ? (
        <PageBoundary featureKey={featureKey}>
          <Suspense fallback={<div className="drag h-[40px] shrink-0" />}>
            <Page projectId={project?.id ?? null} project={project} />
          </Suspense>
        </PageBoundary>
      ) : (
        <Placeholder featureKey={featureKey} />
      )}
    </main>
  )
}

/** "Coming soon" in the same frame every feature page uses. */
function Placeholder({ featureKey }: { featureKey: FeatureKey }) {
  const info = FEATURE_INFO[featureKey]
  return (
    <FeatureShell title={info.title} subtitle={info.subtitle}>
      <FeatureEmpty icon={info.icon} title={`${info.title} is on its way`} text={info.soon} />
    </FeatureShell>
  )
}

/** A per-workspace page opened with no workspace in view: pick one. */
function WorkspaceChooser({ featureKey }: { featureKey: FeatureKey }) {
  const { state, chooseFolder } = useController()
  const openPage = useOpenPage()
  const info = FEATURE_INFO[featureKey]
  return (
    <FeatureShell title={info.title} subtitle={info.subtitle}>
      {state.projects.length === 0 ? (
        <FeatureEmpty
          icon={info.icon}
          title="Add a folder first"
          text="Choose a project folder and Tinihero can write its wiki."
          action={
            <Button tone="primary" onClick={() => void chooseFolder({ stay: true })}>
              Add a project folder
            </Button>
          }
        />
      ) : (
        <>
          <h2 className="mb-[10px] px-[4px] text-[13.5px] text-fg3">Which folder?</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-[10px]" data-workspace-chooser>
            {state.projects.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => openPage(featureKey, { projectId: p.id })}
                className="flex h-[52px] min-w-0 items-center gap-[10px] rounded-[12px] border border-line2 bg-raised px-[14px] text-left"
              >
                <WorkspaceGlyph project={p} />
                <span className="truncate text-[13.5px] text-fg">{p.name}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </FeatureShell>
  )
}

/** One broken page must never take the whole window down. */
class PageBoundary extends Component<{ featureKey: FeatureKey; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }
  override componentDidCatch(err: Error, info: ErrorInfo): void {
    console.error(`helm: the ${this.props.featureKey} page failed`, err, info.componentStack)
  }
  override render(): ReactNode {
    if (!this.state.failed) return this.props.children
    const info = FEATURE_INFO[this.props.featureKey]
    return (
      <FeatureShell title={info.title} subtitle={info.subtitle}>
        <FeatureEmpty icon={info.icon} title="This page hit a problem" text="Tinihero kept running. Close it and open it again; if it keeps happening, tell the AI what you clicked." />
      </FeatureShell>
    )
  }
}
