import { describe, expect, it } from 'vitest'
import type { TimelineItem } from '../../types'
import { chatPictures, pictureFile, pictureKey } from './chat-pictures'

const items: TimelineItem[] = [
  { kind: 'user', id: 'u1', text: 'look', attachments: ['/a/Pasted image 10.00.00.png', '/a/notes.pdf', '/a/cat.JPG'] },
  { kind: 'text', id: 't1', text: 'ok', done: true },
  { kind: 'generated-image', id: 'g1', path: '/x/.codex/generated_images/boat.png' },
  { kind: 'screen', id: 's1', shot: { id: 'shot-1', app: 'Safari', label: 'Safari', width: 1440, height: 900, at: new Date(2026, 11, 4, 9, 5, 7).getTime() } },
  { kind: 'roblox-shot', id: 'r1', path: '/u/roblox-shots/1.png', at: 1 }
] as TimelineItem[]

describe('chatPictures', () => {
  it('lists every picture in the chat in order, skipping files that are not pictures', () => {
    const all = chatPictures(items)
    expect(all.map((p) => p.key)).toEqual([
      pictureKey.attachment('u1', '/a/Pasted image 10.00.00.png'),
      pictureKey.attachment('u1', '/a/cat.JPG'),
      pictureKey.generated('g1'),
      pictureKey.screen('shot-1'),
      pictureKey.saved('r1')
    ])
  })

  it('says what each one is, with a name to save it as', () => {
    const [a, , g, s, r] = chatPictures(items)
    expect(a).toMatchObject({ name: 'Pasted image 10.00.00.png', caption: 'You attached', source: { kind: 'file', path: '/a/Pasted image 10.00.00.png' } })
    expect(g).toMatchObject({ name: 'boat.png', caption: 'Made by the AI', source: { kind: 'file', generated: true } })
    expect(s).toMatchObject({ name: 'Screenshot Safari 09.05.07.png', caption: 'Screenshot of Safari', width: 1440, height: 900, source: { kind: 'screen', id: 'shot-1' } })
    expect(r).toMatchObject({ caption: 'Screenshot' })
  })

  it('only file pictures can be shown in Finder', () => {
    const all = chatPictures(items)
    expect(pictureFile(all[2]!)).toBe('/x/.codex/generated_images/boat.png')
    expect(pictureFile(all[3]!)).toBeNull()
  })

  it('the same file in two messages is two stops', () => {
    const twice = chatPictures([
      { kind: 'user', id: 'u1', text: 'a', attachments: ['/a/x.png'] },
      { kind: 'user', id: 'u2', text: 'b', attachments: ['/a/x.png'] }
    ] as TimelineItem[])
    expect(twice.map((p) => p.key)).toEqual(['att:u1:/a/x.png', 'att:u2:/a/x.png'])
  })
})
