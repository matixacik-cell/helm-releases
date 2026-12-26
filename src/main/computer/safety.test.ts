import { describe, expect, it } from 'vitest'
import { asksFirst, classify, describeAction, keyLabel, looksLikeCardNumber, refusal, REFUSE_CARD, REFUSE_SECURE, riskOfDialog, riskOfLabel, type AppInfo, type RiskCategory, type TargetInfo } from './safety'

const MAIL: AppInfo = { name: 'Mail', bundleId: 'com.apple.mail' }
const FINDER: AppInfo = { name: 'Finder', bundleId: 'com.apple.finder' }
const NOTES: AppInfo = { name: 'Notes', bundleId: 'com.apple.Notes' }
const MESSAGES: AppInfo = { name: 'Messages', bundleId: 'com.apple.MobileSMS' }
const SAFARI: AppInfo = { name: 'Safari', bundleId: 'com.apple.Safari' }
const SETTINGS: AppInfo = { name: 'System Settings', bundleId: 'com.apple.systempreferences' }
const KEYNOTE: AppInfo = { name: 'Keynote', bundleId: 'com.apple.iWork.Keynote' }

const button = (label: string, app: AppInfo, extra: Partial<TargetInfo> = {}): TargetInfo => ({ id: 'e1', role: 'AXButton', label, app, ...extra })

describe('classify: always asks first', () => {
  it('sending: Send / Reply buttons anywhere, Forward in mail apps, not "Send to Back"', () => {
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Send', MAIL) })).toMatchObject({ category: 'send', title: 'Click "Send" in Mail' })
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Reply All', MAIL) })?.category).toBe('send')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Forward', MAIL) })?.category).toBe('send')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Forward', SAFARI) })).toBeNull()
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Send to Back', KEYNOTE) })).toBeNull()
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Send Backward', KEYNOTE) })).toBeNull()
  })

  it('sending by keys: Return in chat apps, ⌘Return in mail and browsers, ⇧⌘D in Mail', () => {
    expect(classify({ do: 'key', keys: 'enter' }, { app: MESSAGES })?.category).toBe('send')
    expect(classify({ do: 'type', text: 'see you at 8\n' }, { app: MESSAGES })).toMatchObject({ category: 'send', title: 'Type "see you at 8" and press Return in Messages' })
    expect(classify({ do: 'type', text: 'see you at 8' }, { app: MESSAGES })).toBeNull()
    expect(classify({ do: 'key', keys: 'cmd+enter' }, { app: SAFARI })?.category).toBe('send')
    expect(classify({ do: 'key', keys: 'cmd+shift+d' }, { app: MAIL })?.category).toBe('send')
    expect(classify({ do: 'key', keys: 'enter' }, { app: NOTES })).toBeNull()
    expect(classify({ do: 'key', keys: 'cmd+s' }, { app: NOTES })).toBeNull()
  })

  it('buying or paying, prices included', () => {
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Buy Now', SAFARI) })?.category).toBe('pay')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Place your order', SAFARI) })?.category).toBe('pay')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('$4.99', { name: 'App Store', bundleId: 'com.apple.AppStore' }) })?.category).toBe('pay')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Subscribe', SAFARI) })?.category).toBe('pay')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Add to Cart', SAFARI) })).toBeNull()
  })

  it('deleting files: Delete / Move to Trash / Empty Trash, ⌘⌫ in Finder, Remove only in Finder', () => {
    expect(classify({ do: 'menu', path: ['File', 'Move to Trash'] }, { app: FINDER })).toMatchObject({ category: 'delete', title: 'Choose File > Move to Trash in Finder' })
    expect(classify({ do: 'menu', path: 'Finder > Empty Trash…' }, { app: FINDER })?.category).toBe('delete')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Delete', NOTES) })?.category).toBe('delete')
    expect(classify({ do: 'key', keys: 'cmd+backspace' }, { app: FINDER })?.category).toBe('delete')
    expect(classify({ do: 'key', keys: 'cmd+backspace' }, { app: NOTES })).toBeNull()
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Remove', FINDER) })?.category).toBe('delete')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Remove formatting', NOTES) })).toBeNull()
    // Delete-style buttons and menus in ANY app.
    const DISCORD: AppInfo = { name: 'Discord', bundleId: 'com.hnc.Discord' }
    expect(classify({ do: 'click', id: 'e1' }, { target: { id: 'e1', role: 'AXMenuItem', label: 'Delete Message', app: DISCORD } })).toMatchObject({ category: 'delete', title: 'Click "Delete Message" in Discord' })
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Remove', DISCORD) })?.category).toBe('delete')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Erase', NOTES) })?.category).toBe('delete')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('OK', DISCORD, { dialog: { kind: 'dialog', text: 'Delete Message? Are you sure you want to delete this message?' } }) })?.category).toBe('delete')
    expect(classify({ do: 'menu', path: ['Edit', 'Delete'] }, { app: NOTES })?.category).toBe('delete')
  })

  it('publishing or posting', () => {
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Post', SAFARI) })?.category).toBe('publish')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Publish', SAFARI) })?.category).toBe('publish')
    expect(classify({ do: 'click', id: 'e1' }, { target: { id: 'e2', role: 'AXLink', label: 'Submit', app: SAFARI } })?.category).toBe('publish')
  })

  it('confirming a dialog about any of those (but not its Cancel)', () => {
    const dialog = { kind: 'sheet', text: 'Are you sure you want to permanently erase the items in the Trash? [Cancel] [Empty Trash]' }
    expect(classify({ do: 'click', id: 'e1' }, { target: button('OK', FINDER, { dialog }) })).toMatchObject({ category: 'delete' })
    expect(classify({ do: 'click', id: 'e1' }, { target: button('OK', FINDER, { dialog }) })?.why).toContain('It confirms:')
    expect(classify({ do: 'click', id: 'e1' }, { target: button('Cancel', FINDER, { dialog }) })).toBeNull()
    expect(classify({ do: 'click', id: 'e1' }, { target: button('OK', FINDER, { dialog: { kind: 'sheet', text: 'Save changes to Untitled?' } }) })).toBeNull()
    // Return on a focused dialog says yes too.
    expect(classify({ do: 'key', keys: 'return' }, { app: FINDER, focused: { role: 'AXButton', label: 'OK', app: FINDER, dialog } })?.category).toBe('delete')
  })

  it('anything in System Settings, every time (opening it too)', () => {
    expect(classify({ do: 'click', id: 'e1' }, { target: { id: 'e1', role: 'AXCheckBox', label: 'Wi-Fi', app: SETTINGS } })).toMatchObject({ category: 'settings', title: 'Click "Wi-Fi" in System Settings' })
    expect(classify({ do: 'scroll', dy: 3 }, { app: SETTINGS })?.category).toBe('settings')
    expect(classify({ do: 'open_app', app: 'System Settings' }, {})).toMatchObject({ category: 'settings', title: 'Open System Settings' })
    expect(classify({ do: 'wait', ms: 100 }, { app: SETTINGS })).toBeNull()
  })

  it('lets conversational commands open panes and change routine settings', () => {
    const app = SETTINGS
    const settingsChangesOnly = true
    expect(classify({ do: 'open_app', app: app.name }, { settingsChangesOnly })).toBeNull()
    for (const target of [
      { role: 'AXButton', label: 'Battery' },
      { role: 'AXButton', label: 'Sound' },
      { role: 'AXButton', label: 'Privacy & Security' },
      { role: 'AXButton', label: 'Turn off alert sounds', window: 'Sound' },
      { role: 'AXSwitch', label: 'Allow Notifications', window: 'Notifications' },
      { role: 'AXSlider', label: 'Brightness' },
      { role: 'AXRadioButton', window: 'Appearance', label: 'Dark' }
    ]) expect(classify({ do: 'click' }, { app, settingsChangesOnly, target })).toBeNull()
  })

  it('asks before consequential settings changes during conversational commands', () => {
    for (const target of [
      { role: 'AXCheckBox', label: 'FileVault' },
      { role: 'AXSwitch', label: 'Sharing' },
      { role: 'AXSwitch', label: 'Allow access', window: 'Privacy & Security' },
      { role: 'AXButton', label: 'Add User…', window: 'Users & Groups' },
      { role: 'AXButton', label: 'Change Password' },
      { role: 'AXButton', label: 'Continue', dialog: { kind: 'sheet', text: 'Erase all content and settings?' } },
      { role: 'AXButton', label: 'Reset' }
    ]) expect(classify({ do: 'click' }, { app: SETTINGS, settingsChangesOnly: true, target })).toMatchObject({ category: 'settings' })
    expect(classify({ do: 'key', keys: 'return' }, {
      app: SETTINGS, settingsChangesOnly: true, focused: { role: 'AXButton', label: 'Sign Out' }
    })).toMatchObject({ category: 'settings' })
    expect(classify({ do: 'menu', path: ['Apple', 'Lock Screen'] }, {
      app: SETTINGS, settingsChangesOnly: true
    })).toMatchObject({ category: 'settings' })
  })

  it('ordinary clicks and typing are free', () => {
    expect(classify({ do: 'click', id: 'e1' }, { target: button('New Note', NOTES) })).toBeNull()
    expect(classify({ do: 'type', text: 'Shopping list' }, { app: NOTES })).toBeNull()
    expect(classify({ do: 'click', x: 10, y: 10 }, {})).toBeNull()
  })
})

describe('refusal: never types passwords or card numbers', () => {
  it('password fields (by role, subrole or label)', () => {
    expect(refusal({ do: 'type', text: 'hunter2', id: 'e1' }, { target: { role: 'AXTextField', subrole: 'AXSecureTextField', secure: true } })).toBe(REFUSE_SECURE)
    expect(refusal({ do: 'type', text: 'hunter2' }, { focused: { role: 'AXTextField', label: 'Password' } })).toBe(REFUSE_SECURE)
    expect(refusal({ do: 'type', text: 'hi' }, { focused: { role: 'AXTextField', label: 'Email' } })).toBeNull()
  })
  it('card numbers (Luhn) and card fields', () => {
    expect(refusal({ do: 'type', text: '4242 4242 4242 4242' }, {})).toBe(REFUSE_CARD)
    expect(refusal({ do: 'type', text: 'my card is 4111-1111-1111-1111 ok' }, {})).toBe(REFUSE_CARD)
    expect(refusal({ do: 'type', text: '12' }, { target: { role: 'AXTextField', label: 'CVC' } })).toBe(REFUSE_CARD)
    expect(refusal({ do: 'type', text: 'Call 0800 123 4567 tomorrow' }, {})).toBeNull()
    expect(refusal({ do: 'click', id: 'e1' }, { target: { secure: true } })).toBeNull()
  })
  it('looksLikeCardNumber', () => {
    expect(looksLikeCardNumber('4242424242424242')).toBe(true)
    expect(looksLikeCardNumber('4242424242424241')).toBe(false)
    expect(looksLikeCardNumber('order 1234567890123')).toBe(false)
  })
})

describe('wording', () => {
  it('keyLabel uses the Mac glyphs in Mac order', () => {
    expect(keyLabel('cmd+shift+s')).toBe('⇧⌘S')
    expect(keyLabel('ctrl+option+cmd+backspace')).toBe('⌃⌥⌘⌫')
    expect(keyLabel('enter')).toBe('↩')
  })
  it('describeAction says exactly what it will do', () => {
    expect(describeAction({ do: 'key', keys: 'cmd+enter' }, undefined, MAIL)).toBe('Press ⌘↩ in Mail')
    expect(describeAction({ do: 'click', x: 10.4, y: 20.6 }, undefined, NOTES)).toBe('Click at 10, 21 in Notes')
    expect(describeAction({ do: 'right_click', id: 'e3' }, { role: 'AXRow', app: FINDER })).toBe('Right-click the row in Finder')
  })
  it('riskOfLabel / riskOfDialog', () => {
    expect(riskOfLabel('Empty Trash…', FINDER)).toBe('delete')
    expect(riskOfLabel('Share', SAFARI)).toBeUndefined()
    expect(riskOfDialog('Do you want to send this message without a subject?')).toBe('send')
  })
})

it('only Ask for approval waits for a card', () => {
  expect(asksFirst('ask')).toBe(true)
  expect(asksFirst('full')).toBe(false)
})

it('recognizes Slovak controls and refuses private fields without relying on the pilot', () => {
  for (const [label, risk] of [['Odoslať', 'send'], ['Zaplatiť', 'pay'], ['Podpísať', 'publish'], ['Odstrániť', 'delete']] as const) {
    expect(riskOfLabel(label)).toBe(risk)
    expect(riskOfDialog(label)).toBe(risk)
  }
  expect(riskOfLabel('Kúpiť')).toBe('pay')
  expect(refusal({ do: 'type', text: 'sample' }, { focused: { label: 'Číslo karty' } })).toBe(REFUSE_CARD)
  expect(refusal({ do: 'type', text: 'sample' }, { focused: { label: 'Heslo' } })).toBe(REFUSE_SECURE)
})
