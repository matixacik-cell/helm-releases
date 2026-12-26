/**
 * What does not wear the app's one hover (hover.css), and why. Everything that is not on this list is on the shared
 * one; src/main/hover-fade.test.ts reads the components and the stylesheets and fails on a hover fill, size, edge or
 * timing of its own.
 *
 * `find` is the class, or a piece of the CSS selector, `file` narrows it to one file.
 */
export interface HoverException {
  what: string
  why: string
  find: readonly string[]
  file?: string
}

export const HOVER_EXCEPTIONS: readonly HoverException[] = [
  // Filled buttons
  { what: 'Filled main buttons', why: 'Already a solid colour: they get lighter or darker, with the shared time and curve.', find: ['hover:bg-action-hi', 'hover:bg-voice-hi', 'hover:bg-hi', 'hover:bg-fg2'] },
  { what: 'Filled buttons of the Dots screens', why: 'Same: a solid colour that gets lighter or darker.', find: ['.soft-pill.is-go', '.dots-voice-button'] },
  { what: 'End and Mute in the Live bar', why: 'White filled buttons: they dim a little.', find: ['hover:opacity-80'], file: 'LiveBar.tsx' },
  { what: 'The update button on the classic rail', why: 'A small filled disc in a bigger click area: the disc itself reacts.', find: ['group-hover:bg-ink/[0.14]', 'group-hover:bg-fg2'], file: 'Rail.tsx' },
  { what: 'Danger buttons', why: 'Red on purpose, so a delete never looks like any other button.', find: ['hover:bg-red/[0.1]'], file: 'settings/ui.tsx' },
  // Controls that are not buttons
  { what: 'Switches', why: 'The track says on or off; a fill over it would hide that.', find: ['hover:bg-fg', 'hover:bg-ink/[0.22]', 'hover:bg-ink/[0.26]', '.helm-mode-switch'] },
  { what: 'Text boxes', why: 'He types there: the edge brightens instead of a fill behind the words.', find: ['hover:border-line3'] },
  { what: 'Text links', why: 'Words in a sentence: underlined, no box around them.', find: ['hover:opacity-70'], file: 'ChatView.tsx' },
  { what: 'Resize bars and drag handles', why: 'A thin line that lights up where he can pull.', find: ['group-hover:bg-line3', 'group-hover:bg-fg4', '.workspace-rail-grip', '.composer-resize'] },
  { what: 'Scrollbars', why: 'Drawn by the system, not a button.', find: ['-webkit-scrollbar-thumb', '[data-sidebar-scroll]:hover'] },
  // Pictures and approved animations
  { what: 'His big profile picture', why: 'It greys in its own shape and says Edit (his choice, 2026-12-23).', find: ['.workspace-profile-picture'] },
  { what: 'The Sites picture and title', why: 'A picture with its own small movement, not a control.', find: ['.ws-sites-art', '[data-discovery-title]'] },
  { what: 'The stacked cards on an empty page', why: 'A picture whose cards fan out, not a control.', find: ['.ws-page-stack'] },
  { what: 'Squares of the activity chart', why: 'A chart: the square itself brightens, its colour is the number.', find: ['hover:brightness-125'], file: 'ProfilePage.tsx' },
  { what: 'Skills and Connectors tabs in the older looks', why: 'Big headings that go from faint to full, beside the shared fill.', find: ['hover:opacity-100'], file: 'skills/Page.tsx' }
]

/**
 * What answers the press itself. Everything else keeps its hover fill while the button is down and goes from there into
 * its chosen look (hover.css, "A click"); src/main/click-through.test.ts fails on any other `active:` class or `:active` rule.
 */
export const PRESS_EXCEPTIONS: readonly HoverException[] = [
  { what: 'Filled main buttons', why: 'Send, Allow, Save and the like do something, they do not take him anywhere: the solid colour darkens under the finger.', find: ['active:bg-press'] },
  { what: 'End and Mute in the Live bar', why: 'White filled buttons: they dim a little more.', find: ['active:opacity-70'], file: 'LiveBar.tsx' },
  { what: 'The knob of a switch', why: 'It stretches toward the other side while pressed, like the system\'s own switch.', find: ['active:[&>span]:w-[18px]'], file: 'settings/ui.tsx' },
  { what: 'Rows he can drag', why: 'Only the pointer changes, to a closed hand.', find: ['active:cursor-grabbing', '.dots-row[data-reorder]:active'] },
  { what: 'The Code / Dots switch and the rail\'s drag handle', why: 'These rules only say that nothing is painted under the pointer.', find: ['.helm-mode-switch:active', '.workspace-rail-grip'] }
]

/** Parts that switch the shared fill off with .own-hover and move in their own way or carry one of the reactions above. */
export const OWN_HOVER_FILES: Readonly<Record<string, string>> = {
  'components/LiveBar.tsx': 'filled buttons',
  'components/codex/Rail.tsx': 'the update disc',
  'components/codex/Dock.tsx': 'the drag handle between the two parts of the rail',
  'components/settings/WorkspaceProfile.tsx': 'his profile picture',
  'components/settings/ProfilePage.tsx': 'chart squares',
  'components/settings/InstructionsPage.tsx': 'text boxes',
  'components/settings/ui.tsx': 'the text box',
  'components/together/JoinSheet.tsx': 'text boxes',
  'components/onboarding/Welcome.tsx': 'the name is a text box, and its pencil stays small and quiet, with no fill',
  'features/automations/Editor.tsx': 'a text box',
  'features/knowledge/Dialog.tsx': 'a text box',
  'features/dots/NewDotSheet.tsx': 'a filled button',
  'features/dots/OnShift.tsx': 'the Heroes themselves: the one under the pointer hops and says its job',
  'features/dots/DesktopComposer.tsx': 'the filled voice button',
  'island/Island.tsx': 'the Dynamic Island itself, which grows'
}
