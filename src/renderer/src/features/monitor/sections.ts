/** Settings > Task monitor's section switches (also found by the settings search). */

import type { MonitorSectionId } from '@shared/settings'

/** Every section switch: [group, id, title, description]. Also the search index (SettingsNav). */
export const MONITOR_SECTION_ROWS: readonly { group: string; id: MonitorSectionId; label: string; hint: string }[] = [
  { group: 'Progress', id: 'goal', label: 'Task goal', hint: 'What you asked for, in one line.' },
  { group: 'Progress', id: 'plan', label: 'Plan', hint: 'The AI’s checklist for a task with several steps, ticked off as it works.' },
  { group: 'Progress', id: 'recap', label: 'Recap', hint: 'Coming back to a task after a while: two or three lines on where it was left. Made once by the task’s own brain (Claude uses its cheapest model), or taken from the last answer.' },
  { group: 'Activity', id: 'processes', label: 'Background commands', hint: 'Dev servers and long commands still running, with a Stop button.' },
  { group: 'Activity', id: 'tools', label: 'Skills and tools', hint: 'What it used this turn, and how often.' },
  { group: 'Activity', id: 'steps', label: 'Steps', hint: 'Every step of this turn in plain words, with the exact command.' },
  { group: 'Activity', id: 'screen', label: 'Screen', hint: 'The latest screenshot when it uses your computer.' },
  { group: 'Results', id: 'artifacts', label: 'Made for you', hint: 'Pages, documents and pictures it made, ready to open.' },
  { group: 'Results', id: 'files', label: 'Files changed', hint: 'Every file it changed: open it, show it, or see the changes.' },
  { group: 'Sources', id: 'pages', label: 'Web pages', hint: 'Pages it opened or fetched.' },
  { group: 'Sources', id: 'sources', label: 'Files and added sources', hint: 'Files it read, links and files you added with +.' }
]

