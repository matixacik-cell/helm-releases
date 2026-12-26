#!/usr/bin/env node
/**
 * FakeComputer with a made-up two-step sign-in page open in Safari, built like the big ones (address, Next,
 * password, Next). Nothing is real: no browser, no network. It logs WHAT was pressed and filled, never a
 * value: a password shows up only as the start of its sha256. Used by scripts/e2e-sign-in.mjs.
 */
import { createHash } from 'node:crypto'
import { FakeComputer, serveStdio } from './fake-computer.mjs'

const HOST = 'accounts.atlas.example'
const STEPS = {
  address: { url: `https://${HOST}/signin/identifier`, rows: [['e201', 'text', 'Sign in'], ['e202', 'textfield', 'Email or phone', 'identifier'], ['e203', 'button', 'Next', 'password']] },
  password: { url: `https://${HOST}/signin/challenge/pwd`, rows: [['e301', 'text', 'Welcome'], ['e302', 'password', 'Enter your password', 'Passwd'], ['e303', 'button', 'Next', 'in']] },
  in: { url: 'https://mail.atlas.example/inbox', rows: [['e401', 'text', 'Inbox'], ['e402', 'button', 'Compose']] }
}
const AX = { textfield: 'AXTextField', password: 'AXTextField', button: 'AXButton', text: 'AXStaticText' }

class FakeSignIn extends FakeComputer {
  step = 'address'
  values = new Map()

  constructor(o) {
    super(o)
    this.safari = this.apps.find((a) => a.name === 'Safari')
    this.front = this.safari
  }

  async handle(req, gen) {
    const ok = (result) => ({ id: req.id, ok: true, result })
    const fail = (error) => ({ id: req.id, ok: false, error })
    const page = STEPS[this.step]
    const web = `e${page.rows[0][0].slice(1, 2)}00`
    const app = this.appInfo(this.safari)
    if (req.cmd === 'ping') {
      const reply = await super.handle(req, gen)
      return { ...reply, result: { ...reply.result, version: '8' } }
    }
    if (req.cmd === 'tree') {
      return ok({ app, count: page.rows.length + 1, text: [`${web} web "Atlas" url "${page.url}"`, ...page.rows.map(([id, role, label]) => `  ${id} ${role} "${label}"${this.values.has(id) ? ` = "${this.values.get(id)}"` : ''}`)].join('\n') })
    }
    if (req.cmd === 'resolve' && req.targets?.every((t) => t.id)) {
      return ok({ frontmost: app, targets: req.targets.map(({ id }) => {
        if (id === web) return { id, app, role: 'AXWebArea', url: page.url }
        const row = page.rows.find((r) => r[0] === id)
        if (!row) return { id, error: 'gone' }
        const secure = row[1] === 'password'
        return { id, app, role: AX[row[1]], label: row[2], name: secure || row[1] === 'textfield' ? row[3] : undefined, secure, enabled: true, ...(secure ? {} : { value: this.values.get(id) ?? '' }) }
      }) })
    }
    if (req.cmd === 'act') {
      for (const a of req.actions ?? []) {
        const row = page.rows.find((r) => r[0] === a.id)
        if (!row) return fail('No such element.')
        if (a.do === 'click') {
          this.record({ do: 'click', label: row[2] })
          if (row[3]) this.step = row[3]
        } else if (row[1] === 'password') {
          if (!a.secure || a.expect?.host !== HOST) return fail('WRONG_PLACE')
          this.record({ do: 'password', sha: createHash('sha256').update(a.text).digest('hex').slice(0, 16), at: Date.now() })
          this.step = 'in'
          return ok({ typed: true, characters: Array.from(a.text).length, submitted: true })
        } else {
          this.record({ do: 'type', field: row[2] })
          this.values.set(a.id, a.text)
        }
      }
      return ok({ done: req.actions.length })
    }
    return super.handle(req, gen)
  }
}

serveStdio(new FakeSignIn({ logFile: process.env.HELM_COMPUTER_FAKE_LOG }))
