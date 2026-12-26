/**
 * What happened to each message, step by step, inside a hidden test Helm: accepted, program started, prompt taken,
 * request left, first data, end. No change to Helm itself: it wraps the running ChatManager (`__helmTest.chats`) and the
 * Pi chats it makes. Kinds, ids and times only, never a word of a chat.
 *
 *   await traceChats(app)            right after the first window is there
 *   await printTrace(app, 'why')     when a message got no answer
 */

/**
 * A hidden window copies every painted frame to the main program. With no limit that took up to 3.6 GB on GitHub's
 * Windows machine, and the test's own window stood still for a minute.
 */
const fewFrames = (app) =>
  app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.webContents.isOffscreen()) w.webContents.setFrameRate(5)
  })

export async function traceChats(app) {
  await fewFrames(app)
  await app.evaluate(() => {
    const chats = globalThis.__helmTest.chats
    const t0 = Date.now()
    const rows = (globalThis.__chatTrace = [])
    const short = (id) => String(id ?? '').slice(-6)
    const add = (chat, what) => {
      rows.push(`${((Date.now() - t0) / 1000).toFixed(2).padStart(7)}  ${short(chat).padEnd(6)}  ${what}`)
      if (rows.length > 4000) rows.splice(0, 1000)
    }
    const wrap = (target, name, idOf, note = () => '', result = () => '') => {
      const real = target[name]
      if (typeof real !== 'function') return add('', `(no ${name} to trace)`)
      target[name] = function (...args) {
        const id = idOf.call(this, args)
        const at = Date.now()
        add(id, `${name} ${note.call(this, args)}`)
        const done = (how) => add(id, `${name} -> ${how} (${Date.now() - at} ms)`)
        let out
        try {
          out = real.apply(this, args)
        } catch (e) {
          done(`threw ${e?.message}`)
          throw e
        }
        if (typeof out?.then !== 'function') return out
        return out.then((v) => (done(`ok ${result.call(this, v)}`), v), (e) => { done(`FAILED ${e?.message}`); throw e })
      }
    }
    // Memory, whenever it moved by 200 MB.
    let seen = 0
    setInterval(() => {
      const mb = Math.round(process.memoryUsage().rss / 1048576)
      if (Math.abs(mb - seen) < 200) return
      seen = mb
      add('', `Tinihero's main program takes ${mb} MB`)
    }, 2000).unref()
    const reqNote = ([r]) => `${r?.model ?? ''} ${r?.effort ?? ''} ${r?.composing ? 'typing' : ''}`
    const byReq = ([r]) => r?.chatId
    const first = ([id]) => id
    wrap(chats, 'warm', byReq, reqNote)
    wrap(chats, 'startWarm', byReq, reqNote)
    wrap(chats, 'start', byReq, reqNote)
    wrap(chats, 'send', first)
    wrap(chats, 'runTurn', ([, id]) => id)
    wrap(chats, 'coolWarm', () => chats.warmed?.chatId)
    for (const n of ['park', 'rest', 'revive', 'cancel', 'clear', 'dispose']) wrap(chats, n, first)
    const publish = chats.publishEngineEvent
    let last = ''
    chats.publishEngineEvent = function (e) {
      const what = e.type === 'activity' ? `activity ${e.activity.kind} ${e.activity.mark ?? ''}` : e.type === 'turn-done' ? `turn-done ${e.reason}` : e.type === 'error' ? `error ${e.message}` : e.type
      if (what !== last || !/delta/.test(what)) add(e.chatId, `event ${what}`)
      last = what
      return publish.call(this, e)
    }
    const known = new WeakSet()
    const open = chats.open
    chats.open = async function (...args) {
      const id = args[0]?.chatId
      const at = Date.now()
      add(id, `open ${reqNote(args)}`)
      // The Pi chat's class is reachable only from an instance: its methods are traced from the second chat on.
      const out = await open.apply(this, args)
      add(id, `open -> ok (${Date.now() - at} ms)`)
      const chat = this.chats.get(id)
      const proto = chat && Object.getPrototypeOf(chat)
      if (proto && !known.has(proto) && typeof proto.ensureProcess === 'function') {
        known.add(proto)
        const own = function () { return this.chatId }
        wrap(proto, 'ensureProcess', own, function () { return `pid ${this.pid ?? 'none'}` }, function (v) { return `${v} pid ${this.pid ?? 'none'} ${this.lastStartError ?? ''}` })
        wrap(proto, 'stopProcess', own, function ([p]) { return `pid ${(p ?? this.proc)?.child.pid ?? 'none'}` })
        wrap(proto, 'request', own, ([c]) => c.type, (v) => (v ? `success=${v.success} ${v.error ?? ''}` : 'NO ANSWER'))
        wrap(proto, 'send', own)
        wrap(proto, 'dispose', own)
        const onLine = proto.onLine
        proto.onLine = function (line) {
          const type = /"type":"([\w-]+)"/.exec(line)?.[1]
          if (type !== 'message_update') add(this.chatId, `pi says ${type}`)
          return onLine.call(this, line)
        }
        const onExit = proto.onExit
        proto.onExit = function (p, code, signal) {
          add(this.chatId, `pi pid ${p.child.pid} is gone, code ${code} ${signal ?? ''}`)
          return onExit.call(this, p, code, signal)
        }
      }
      return out
    }
  })
}

/** The last `rows` lines of the trace, and for every open chat its program and what it last wrote to stderr. */
export async function printTrace(app, why, rows = 400) {
  const lines = await app.evaluate((_, n) => {
    const { chats } = globalThis.__helmTest
    const open = [...chats.chats].map(([id, c]) => `open chat ${id.slice(-6)}: pid ${c.pid ?? 'none'}, turn ${c.turn ? 'running' : 'none'}, waiting for ${c.pending?.size ?? 0} answers, stderr: ${(c.stderr ?? '').slice(-600)}`)
    return [...(globalThis.__chatTrace ?? []).slice(-n), ...open, `starting ahead: ${chats.warmStarting?.chatId.slice(-6) ?? 'none'}, ready ahead: ${chats.warmed?.chatId.slice(-6) ?? 'none'}`]
  }, rows).catch((e) => [`no trace: ${e?.message}`])
  console.log(`---- trace: ${why}\n${lines.join('\n')}\n---- end of trace`)
}
