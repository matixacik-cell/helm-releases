import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SetupFlow, paneUrls } from './setup'

function fixture() {
  const perms = { accessibility: true, screenRecording: false }
  const deps = {
    perms: vi.fn(async () => ({ ...perms })),
    request: vi.fn(async () => {}),
    open: vi.fn(async (_url: string) => {}),
    onState: vi.fn(),
    finish: vi.fn(),
    pollMs: 100
  }
  return { ...deps, permissions: perms, flow: new SetupFlow(deps) }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('offers one chat a single switch, replaces it across panes and dismisses before setup starts', async () => {
  const { flow, onState, finish, request, open } = fixture()
  flow.offer('a', ['screen'])
  flow.offer('a', ['screen'])
  expect(onState).toHaveBeenCalledTimes(1)
  flow.offer('b', ['accessibility', 'screen'])
  expect(flow.current).toEqual({ phase: 'offered', chatId: 'b', step: 'accessibility' })
  flow.cancel()
  expect(finish).toHaveBeenCalledWith(false)
  await flow.refresh()
  expect(flow.current).toEqual({ phase: 'cancelled' })
  expect(request).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('says why macOS asks again while the renamed helper waits, and stops saying it', async () => {
  const { flow: _, ...deps } = fixture()
  let renamed = true
  const flow = new SetupFlow({ ...deps, renamed: () => renamed })
  flow.offer('a', ['accessibility'])
  expect(flow.current).toEqual({ phase: 'offered', chatId: 'a', step: 'accessibility', renamed: true })
  renamed = false
  flow.cancel()
  flow.offer('a', ['screen'])
  expect(flow.current).toEqual({ phase: 'offered', chatId: 'a', step: 'screen' })
})

it('focus checks silently even without a button press and closes the card on grant', async () => {
  const { flow, permissions, finish, request, open } = fixture()
  await flow.refresh()
  expect(flow.current.phase).toBe('idle')
  flow.offer('a', ['screen'])
  permissions.screenRecording = true
  await flow.refresh()
  expect(flow.current).toEqual({ phase: 'done' })
  expect(finish).toHaveBeenCalledWith(true)
  expect(request).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('opens Screen Recording once even on repeated presses, then retires the offer and stops polling', async () => {
  const { flow, permissions, finish, request, open, perms } = fixture()
  flow.offer('a', ['screen'])
  await Promise.all([flow.start(), flow.start()])
  await flow.start()
  expect(request.mock.calls).toEqual([['screen']])
  expect(open.mock.calls).toEqual([['x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture']])
  permissions.screenRecording = true
  await vi.advanceTimersByTimeAsync(500)
  expect(flow.current).toEqual({ phase: 'done' })
  expect(finish).toHaveBeenCalledExactlyOnceWith(true)
  expect(perms).toHaveBeenCalledTimes(2)
})

it('when both are missing, changes the same offer without opening another pane unasked', async () => {
  const { flow, permissions, request, open } = fixture()
  permissions.accessibility = false
  flow.offer('a', ['accessibility', 'screen'])
  open.mockRejectedValueOnce(Error('unknown URL'))
  await flow.start()
  expect(open.mock.calls.flat()).toEqual(paneUrls('accessibility'))
  expect(paneUrls('accessibility')[0]).toContain('?Privacy_Accessibility')
  permissions.accessibility = true
  await vi.advanceTimersByTimeAsync(500)
  expect(flow.current).toEqual({ phase: 'offered', step: 'screen', chatId: 'a' })
  expect(request.mock.calls).toEqual([['accessibility']])
  await flow.start()
  expect(open.mock.calls.at(-1)).toEqual([paneUrls('screen')[0]])
})

it('dismissal wins over a late check, including when setup was still opening', async () => {
  const { flow, permissions, finish, open } = fixture()
  flow.offer('a', ['screen'])
  const opening = flow.start()
  flow.cancel()
  await opening
  expect(open).not.toHaveBeenCalled()
  flow.offer('a', ['screen'])
  await flow.start()
  permissions.screenRecording = true
  const returning = flow.refresh()
  flow.cancel()
  await returning
  await vi.advanceTimersByTimeAsync(500)
  expect(flow.current.phase).toBe('cancelled')
  expect(finish).not.toHaveBeenCalledWith(true)
})

it('opens nothing if a fresh check succeeds or the helper cannot be reached', async () => {
  const { flow, perms, permissions, request, open } = fixture()
  permissions.screenRecording = true
  await flow.start()
  expect(flow.current.phase).toBe('done')
  perms.mockRejectedValueOnce(Error('offline'))
  await flow.start()
  expect(flow.current.phase).toBe('cancelled')
  expect(request).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('keeps the Screen Recording deep link for a screen request even when both switches are off', async () => {
  const { flow, permissions, open } = fixture()
  permissions.accessibility = false
  flow.offer('a', ['screen', 'accessibility'])
  await flow.start()
  expect(open.mock.calls).toEqual([[paneUrls('screen')[0]]])
  flow.cancel()
})
