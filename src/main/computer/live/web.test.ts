import { afterEach, expect, it, vi } from 'vitest'
import { WebPilot, type WebRoute } from './web'

const youtube = 'https://www.youtube.com'
const videos = youtube + '/@JoeBartolozzi/videos'
const route: WebRoute = { kind: 'address', creator: 'Joe Bartolozzi', value: videos }
const tree = (url: string, ...rows: string[]) =>
  ['Chrome', 'e1 web "YouTube" url "' + url + '"', ...rows.map(r => '  ' + r)].join('\n')
const link = 'e4 link "Newest" url "' + youtube + '/watch"'
afterEach(() => vi.useRealTimers())

function submitted(request = route) {
  const progress = vi.fn()
  const pilot = new WebPilot(progress)
  expect(pilot.next(request, '').action).toContain(request.value)
  pilot.sent(request, 'k return')
  return { pilot, progress, next: (view: string) => pilot.next(request, view) }
}

it('does not trust another channel, a nested frame or unrelated links', () => {
  const { next } = submitted()
  expect(next(tree(videos.replace('@JoeBartolozzi', '@Other'), link))).toEqual({})
  expect(next(tree(videos.replace('.com/', '.com.example/'), link))).toEqual({})
  expect(next(tree(videos, 'e2 web "Embedded" url "https://example.com"', '  ' + link,
    'e5 link "Video" url "https://example.com/watch"'))).toEqual({})
})

it('switches to Latest, chooses the first regular upload, and checks for Pause after pressing Play once', () => {
  const { pilot, progress, next } = submitted()
  const popular = tree(videos, 'e2 button "Latest"', 'e3 button "Popular" selected', link)
  expect(next(popular)).toEqual({ action: 'c e2' })
  pilot.sent(route, 'c e2')
  expect(next(popular)).toEqual({})
  expect(next(tree(videos, 'e2 button "Latest" selected', link, link.replace('e4', 'e5')))).toEqual({ action: 'c e4' })
  pilot.sent(route, 'c e4')
  const paused = tree(youtube + '/watch', 'e7 button "Play (k)"')
  expect(next(paused)).toEqual({ action: 'c e7' })
  pilot.sent(route, 'c e7')
  expect(next(paused)).toEqual({})
  expect(progress).not.toHaveBeenCalledWith('Playing the newest video.')
  expect(next(paused.replace('Play', 'Pause'))).toEqual({ reply: 'Playing the newest video.' })
})

it('never selects between two same-name channels or declares success after a timeout', () => {
  vi.useFakeTimers()
  const { next } = submitted({ kind: 'address', creator: 'Ada', value: youtube + '/results?search_query=Ada' })
  const results = tree(youtube + '/results', 'e2 link "Ada" url "' + youtube + '/@first"', 'e3 link "Ada" url "' + youtube + '/@second"')
  expect(next(results)).toEqual({})
  vi.advanceTimersByTime(4500)
  expect(next(results).error).toMatch(/couldn’t verify/)
})

it('restricts frame responses to one expected target and verifies the next image', () => {
  const { pilot, progress, next } = submitted()
  for (const unsafe of ['k cmd+q', 'done playing', 'done upload 200,14', 'done play 200,300', 'done upload 200,300\nk cmd+q'])
    expect(pilot.fromFrame(unsafe)).toBeUndefined()
  expect(progress).not.toHaveBeenCalledWith('Playing the newest video.')
  expect(pilot.fromFrame('done latest 180,400')).toBe('c 180,400')
  pilot.sent(route, 'c 180,400')
  expect(pilot.fromFrame('done latest 180,400')).toBeUndefined()
  expect(pilot.fromFrame('done upload 220,550')).toBe('c 220,550')
  pilot.sent(route, 'c 220,550')
  expect(pilot.fromFrame('done upload 220,550')).toBeUndefined()
  expect(pilot.fromFrame('done play 500,500')).toBe('c 500,500')
  pilot.sent(route, 'c 500,500')
  expect(pilot.fromFrame('done play 500,500')).toBeUndefined()
  pilot.fromFrame('done playing')
  expect(next('')).toEqual({ reply: 'Playing the newest video.' })
})

it('only builds a YouTube videos URL from a valid visible handle', () => {
  const { pilot, next } = submitted({ kind: 'address', creator: 'Ada', value: youtube + '/results?search_query=Ada' })
  pilot.fromFrame('done @Ada/../../other')
  expect(next('')).toEqual({})
  pilot.fromFrame('done @AdaMakes')
  expect(next('').action).toContain('https://www.youtube.com/@AdaMakes/videos')
})

it('only permits navigation to the verified upload during speech', () => {
  const { pilot, next } = submitted()
  expect(pilot.followingUpload).toBe(false)
  next(tree(videos, 'e2 button "Latest"', 'e3 button "Popular" selected', link))
  expect(pilot.followingUpload).toBe(false)
  pilot.sent(route, 'c e2')
  expect(next(tree(videos, 'e2 button "Latest" selected', link))).toEqual({ action: 'c e4' })
  expect(pilot.followingUpload).toBe(true)
  pilot.sent(route, 'c e4')
  next(tree(youtube + '/watch', 'e7 button "Play"'))
  expect(pilot.followingUpload).toBe(false)
})
