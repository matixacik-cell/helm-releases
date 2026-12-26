/**
 * "Fill in this form" with the saved details, for scripts/e2e-logins.mjs: Helm's own ComputerService and the file the app
 * wrote, without a window. In the app only a Live call says these words, and Live is on the Mac only.
 * e2e-logins bundles this (it imports Helm's TypeScript) and passes one JSON object in HELM_FORM_CHECK.
 */
import { HelperProcess } from '../../src/main/computer/helper.ts'
import { ComputerService } from '../../src/main/computer/service.ts'
import { SpeechTargets } from '../../src/main/computer/live/spoken-target.ts'
import { sealer } from '../../src/main/logins/seal.ts'
import { Vault } from '../../src/main/logins/store.ts'
import { windowsBaseEnv } from '../../src/main/platform.ts'

const o = JSON.parse(process.env.HELM_FORM_CHECK)
const env = process.platform === 'win32' ? windowsBaseEnv(process.env) : {}
const helper = new HelperProcess(() => ({ command: o.helper[0], args: o.helper.slice(1), env: { ...env, PATH: process.env.PATH ?? '' } }))
const vault = new Vault(o.vault, sealer(async () => ({ file: o.seal[0], args: o.seal.slice(1), env, timeoutMs: 30_000 })))
const service = new ComputerService({ helper, vault, enabled: () => true, accessOf: () => 'full', unavailable: () => null, emit: () => undefined, shotsDir: o.shots, self: { pid: process.pid, bundleIds: ['com.matixacik.helm'] } })
service.onTurnStart('chat')
const result = await service.runPrivate('chat', o.words, { final: true, access: 'full', typed: true, targets: new SpeechTargets({ names: [] }), target: {}, history: '', card() {}, answered() {}, event() {} })
console.log(`RESULT ${JSON.stringify(result?.text ?? null)}`)
process.exit(0)
