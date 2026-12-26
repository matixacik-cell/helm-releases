import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DictationService, privacyUrls } from './service'
import { dictationCommand, type DictationHelper } from './helper'
import type { ModelManager } from './model'

function setup(answers: Record<string, unknown>, opts: { fixture?: string | null; smart?: boolean; platform?: NodeJS.Platform; model?: ModelManager } = {}) {
  const calls: { cmd: string; args: Record<string, unknown> }[] = []
  const helper = {
    available: true,
    onEvent: () => undefined,
    call: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
      calls.push({ cmd, args })
      const a = answers[cmd]
      if (a instanceof Error) throw a
      return a ?? {}
    }),
    stop: vi.fn(async () => undefined)
  } as unknown as DictationHelper
  const events: unknown[] = []
  const svc = new DictationService({ helper, emit: (e) => events.push(e), openExternal: vi.fn(async () => undefined), enabled: () => true, smartEnabled: () => opts.smart !== false, fixture: opts.fixture ?? null, platform: opts.platform ?? 'darwin', model: opts.model })
  return { svc, calls, events, helper }
}

describe('dictation service', () => {
  it('a recorded fixture replaces the mic and never needs its permission', async () => {
    const { svc, calls } = setup({ perms: { mic: 'denied', speech: 'not-needed', engine: 'speechanalyzer', smart: 'off' } }, { fixture: '/tmp/x.aiff' })
    expect((await svc.status()).mic).toBe('granted')
    await svc.start({ id: 'a', language: 'en-US' })
    expect(calls.find((c) => c.cmd === 'start')?.args).toMatchObject({ file: '/tmp/x.aiff', paced: true, session: 'a' })
  })
  it('the mic is what start uses otherwise', async () => {
    const { svc, calls } = setup({})
    await svc.start({ id: 'a', language: 'zz' })
    const args = calls.find((c) => c.cmd === 'start')?.args
    expect(args?.file).toBeUndefined()
    expect(args?.locale).toBe('auto')
  })
  it('names the failure', async () => {
    const { svc } = setup({ start: new Error('mic-denied') })
    expect(await svc.start({ id: 'a', language: 'auto' })).toEqual({ ok: false, code: 'mic-denied' })
  })
  it('guards the smart answer, keeps stage 1 on failure', async () => {
    const good = setup({ format: { text: '  Call Parker and tell him that the launch moved to the end of next month.  ' } })
    expect(await good.svc.smart('call Parker and tell him that the launch moved to the end of next month')).toMatchObject({ ok: true, text: 'Call Parker and tell him that the launch moved to the end of next month.' })
    const bad = setup({ format: { text: 'Banana.' } })
    expect(await bad.svc.smart('call Parker and tell him that the launch moved to the end of next month')).toMatchObject({ ok: false, reason: 'overlap' })
    const err = setup({ format: new Error('guardrail') })
    expect(await err.svc.smart('some long text about something here today okay')).toMatchObject({ ok: false, reason: 'guardrail' })
    const off = setup({}, { smart: false })
    expect(await off.svc.smart('x')).toMatchObject({ ok: false, reason: 'off' })
  })
  it('a fresh status restarts the helper (macOS shows new grants to new processes)', async () => {
    const { svc, helper } = setup({ perms: { mic: 'denied', speech: 'not-needed', engine: 'speechanalyzer', smart: 'off' } })
    await svc.status(true)
    expect((helper.stop as ReturnType<typeof vi.fn>).mock.calls.length).toBe(1)
  })
  it('opens the exact privacy pane', () => {
    expect(privacyUrls('mic')[0]).toContain('Privacy_Microphone')
    expect(privacyUrls('speech')[0]).toContain('Privacy_SpeechRecognition')
  })

  describe('Windows', () => {
    const missing = { state: 'missing', received: 0, total: 148 } as const
    const ready = { state: 'ready', received: 148, total: 148 } as const
    const perms = { mic: 'granted', speech: 'not-needed', engine: 'whisper', smart: 'unsupported' }
    const win = (status: unknown, path: string | null) => ({ platform: 'win32' as const, model: { status, path, invalidate: vi.fn(async () => undefined), download: vi.fn(async () => undefined) } as unknown as ModelManager })

    it('reports the model state and stays available while it is missing', async () => {
      const { svc } = setup({ perms }, win(missing, null))
      expect(await svc.status()).toMatchObject({ available: true, engine: 'whisper', model: missing })
    })
    it('refuses to start without the model, and never launches the mic', async () => {
      const { svc, calls } = setup({ perms }, win(missing, null))
      expect(await svc.start({ id: 'a', language: 'auto' })).toEqual({ ok: false, code: 'model-missing' })
      expect(calls.find((c) => c.cmd === 'start')).toBeUndefined()
    })
    it('passes the model path to warm and start', async () => {
      const { svc, calls } = setup({ perms }, win(ready, 'C:\\Users\\Žofia N\\m.bin'))
      await svc.warm('auto')
      await svc.start({ id: 'a', language: 'sk-SK' })
      expect(calls.find((c) => c.cmd === 'warm')?.args).toMatchObject({ model: 'C:\\Users\\Žofia N\\m.bin' })
      expect(calls.find((c) => c.cmd === 'start')?.args).toMatchObject({ model: 'C:\\Users\\Žofia N\\m.bin', locale: 'sk-SK' })
    })
    it('does not warm before the model exists', async () => {
      const { svc, calls } = setup({ perms }, win(missing, null))
      await svc.warm('auto')
      expect(calls).toHaveLength(0)
    })
    it('a fresh status keeps the helper running (Windows reads the switch live, the model stays loaded)', async () => {
      const { svc, helper } = setup({ perms }, win(ready, 'm.bin'))
      await svc.status(true)
      expect((helper.stop as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0)
    })
    it('opens Windows Privacy > Microphone', async () => {
      const opened: string[] = []
      const { svc } = setup({ perms }, win(ready, 'm.bin'))
      ;(svc as unknown as { d: { openExternal: (u: string) => Promise<void> } }).d.openExternal = async (u) => void opened.push(u)
      await svc.openPrivacy('mic')
      expect(opened).toEqual(['ms-settings:privacy-microphone'])
    })
    it('a model Whisper cannot read is thrown away', () => {
      const o = win(ready, 'm.bin')
      let fire: (e: { event: string; id: string; code: string }) => void = () => undefined
      const helper = { available: true, set onEvent(f: typeof fire) { fire = f }, call: vi.fn(), stop: vi.fn() } as unknown as DictationHelper
      const events: unknown[] = []
      new DictationService({ helper, emit: (e) => events.push(e), openExternal: vi.fn(async () => undefined), enabled: () => true, smartEnabled: () => false, platform: 'win32', model: o.model })
      fire({ event: 'error', id: 'x', code: 'model-failed' })
      expect(o.model.invalidate).toHaveBeenCalled()
      expect(events).toEqual([{ id: 'x', type: 'error', code: 'model-failed' }])
    })
    it('the Mac is unchanged: no model in its calls or status', async () => {
      const { svc, calls } = setup({ perms: { mic: 'granted', speech: 'not-needed', engine: 'speechanalyzer', smart: 'off' } })
      expect((await svc.status()).model).toBeUndefined()
      await svc.start({ id: 'a', language: 'auto' })
      expect(calls.find((c) => c.cmd === 'start')?.args.model).toBeUndefined()
    })
    it('finds the packaged helper, and keeps the variables a Windows program needs', () => {
      const cmd = (packaged: boolean) => dictationCommand({ env: { SystemRoot: 'C:\\Windows', TEMP: 't', SECRET_THING: 'x' }, packaged, resourcesPath: join(process.cwd(), 'build'), appPath: process.cwd(), nodeRunner: 'n', platform: 'win32' })
      expect(cmd(false)?.command).toMatch(/dictation-win[\\/]helm-dictation\.exe$/)
      expect(cmd(false)?.env.SystemRoot).toBe('C:\\Windows')
      expect(cmd(false)?.env.SECRET_THING).toBeUndefined()
      expect(cmd(true)).toBeNull() // resources/dictation is not there in this checkout
    })
  })
})
