/**
 * Settings > Task monitor, from top to bottom:
 * Display (mode, default visibility), then one
 * card per part of the panel with a switch per section. Hiding a section never
 * stops what it shows (commands keep running).
 */
import type { HelmSettings, MonitorMode, MonitorSectionId } from '@shared/settings'
import { useSettings } from './SettingsView'
import { Group, Page, Row, Select, Switch } from './ui'
import { shortcut } from '../../lib/keys'
import { MONITOR_SECTION_ROWS } from '../../features/monitor/sections'

const MODE_OPTIONS: { id: MonitorMode; label: string; hint: string }[] = [
  { id: 'fixed', label: 'Fixed', hint: 'A column on the right of the task' },
  { id: 'floating', label: 'Floating', hint: 'A layer over the task' }
]

const VIS_OPTIONS: { id: 'shown' | 'hidden'; label: string }[] = [
  { id: 'hidden', label: 'Hidden by default' },
  { id: 'shown', label: 'Shown by default' }
]

export function TaskMonitorPage() {
  const [s, update] = useSettings()
  const t = s.taskMonitor
  const set = (patch: Partial<HelmSettings['taskMonitor']>) => update((x) => ({ ...x, taskMonitor: { ...x.taskMonitor, ...patch } }))
  const setSection = (id: MonitorSectionId, v: boolean) => update((x) => ({ ...x, taskMonitor: { ...x.taskMonitor, sections: { ...x.taskMonitor.sections, [id]: v } } }))
  const groups = [...new Set(MONITOR_SECTION_ROWS.map((r) => r.group))]
  return (
    <Page title="Task monitor" description={`How the task monitor shows and what it shows. Open it with the checklist button at the top of a task, or ${shortcut('⌘I')}. Changes apply to every task at once.`}>
      <Group title="Display">
        <Row id="monitor-mode" label="Task monitor mode" hint="Fixed sits to the right of the task; floating opens over it.">
          <Select label="Task monitor mode" value={t.mode} options={MODE_OPTIONS} onChange={(v) => set({ mode: v })} width={240} />
        </Row>
        <Row id="monitor-default" label="Fixed default visibility" hint="Whether the fixed monitor opens on a task you have not opened or closed it on yet.">
          <Select
            label="Fixed default visibility"
            value={t.showByDefault ? 'shown' : 'hidden'}
            options={VIS_OPTIONS}
            onChange={(v) => set({ showByDefault: v === 'shown' })}
            disabled={t.mode !== 'fixed'}
            width={210}
          />
        </Row>
        <Row id="monitor-long-jobs" label="Open by itself on longer jobs" hint="Shows a short list: what is done, what it is on now and what comes next. Close it and it stays closed on that task.">
          <Switch label="Open by itself on longer jobs" checked={t.openOnLongJobs} onChange={(v) => set({ openOnLongJobs: v })} disabled={t.mode !== 'fixed'} />
        </Row>
      </Group>
      {groups.map((g) => (
        <Group key={g} title={g}>
          {MONITOR_SECTION_ROWS.filter((r) => r.group === g).map((r) => (
            <Row key={r.id} id={`monitor-${r.id}`} label={r.label} hint={r.hint}>
              <Switch label={r.label} checked={t.sections[r.id]} onChange={(v) => setSection(r.id, v)} />
            </Row>
          ))}
        </Group>
      ))}
    </Page>
  )
}
