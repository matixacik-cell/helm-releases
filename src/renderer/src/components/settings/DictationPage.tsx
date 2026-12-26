/** Settings > Dictation: on/off, language, send-when-done, smart formatting, the microphone permission. */
import { useCallback, useEffect, useState } from 'react'
import { DICTATION_LANGUAGES, SMART_MODEL_LABEL, SPEECH_MODEL_MB, type DictationStatus, type ModelKind, type SpeechModelStatus, type WordFix } from '@shared/dictation'
import { ModelBar, modelSentence } from '../../features/dictation/DictationControls'
import { isWin } from '../../lib/platform'
import { useSettings } from './SettingsView'
import { Button, Group, Page, Row, Select, StatusText, Switch } from './ui'

const permText: Record<string, string> = { granted: 'On', 'not-needed': 'Not needed', denied: 'Off', restricted: 'Blocked', undetermined: 'Not asked yet' }

const FIELD = 'h-[30px] min-w-0 flex-1 rounded-[7px] border border-line2 bg-field px-[9px] text-[13px] text-fg placeholder:text-fg3 focus:border-focus'

/** Common word corrections: words the mic gets wrong, fixed instantly (whole words only) and used as listening hints. */
function WordList({ fixes, onChange }: { fixes: WordFix[]; onChange: (f: WordFix[]) => void }) {
  const [heard, setHeard] = useState('')
  const [write, setWrite] = useState('')
  const add = () => {
    const h = heard.trim()
    const w = write.trim()
    if (!h || !w) return
    onChange([...fixes.filter((f) => f.heard.toLowerCase() !== h.toLowerCase()), { heard: h, write: w }])
    setHeard('')
    setWrite('')
  }
  return (
    <Group title="Common word corrections" footer="Add names and words the mic gets wrong. Only whole words change, and Tinihero also listens for them and tells the smart pass how they are spelled.">
      {fixes.map((f) => (
        <Row key={f.heard} id={`dictation-word-${f.heard}`} label={f.heard} hint={`becomes ${f.write}`} >
          <Button tone="ghost" aria-label={`Remove ${f.heard}`} onClick={() => onChange(fixes.filter((x) => x.heard !== f.heard))} data-dictation-remove-word={f.heard}>
            Remove
          </Button>
        </Row>
      ))}
      <div id="dictation-words" data-setting="dictation-words" className="flex items-center gap-[8px] py-[10px]" data-dictation-add-word>
        <input aria-label="What the mic writes" placeholder="What the mic writes" value={heard} onChange={(e) => setHeard(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} className={FIELD} />
        <input aria-label="What it should be" placeholder="What it should be" value={write} onChange={(e) => setWrite(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} className={FIELD} />
        <Button disabled={!heard.trim() || !write.trim()} onClick={add}>
          Add
        </Button>
      </div>
    </Group>
  )
}

/** Windows: where a downloaded model stands, and the one button that fits. */
function ModelRow(props: { kind: ModelKind; model: SpeechModelStatus; api: NonNullable<Window['helm']>['dictation']; title: string; label: string; readyHint: string; offer: string; footer: string }) {
  const { kind, model, api } = props
  const busy = model.state === 'downloading' || model.state === 'verifying'
  const ready = model.state === 'ready'
  const hint = ready ? props.readyHint : modelSentence(model, props.offer)
  const words = ready ? 'Ready' : model.state === 'verifying' ? 'Checking' : model.state === 'downloading' ? `${model.total ? Math.round((model.received / model.total) * 100) : 0}%` : 'Not downloaded'
  return (
    <Group title={props.title} footer={props.footer}>
      <Row id={`dictation-${kind}-model`} label={props.label} hint={hint}>
        <span className="flex items-center gap-[10px]" data-dictation-model={model.state} data-model-kind={kind}>
          {busy && <ModelBar model={model} className="w-[128px]" />}
          <StatusText ok={ready ? true : model.state === 'failed' ? false : null}>{words}</StatusText>
          {busy ? (
            <Button disabled={model.state === 'verifying'} onClick={() => void api?.cancelModel(kind)} data-dictation-model-cancel>
              Cancel
            </Button>
          ) : ready ? (
            <Button tone="ghost" onClick={() => void api?.removeModel(kind)} data-dictation-model-remove>
              Remove
            </Button>
          ) : (
            <Button tone="primary" onClick={() => void api?.downloadModel(kind)} data-dictation-model-download>
              {model.state === 'failed' ? 'Try again' : model.received > 0 ? 'Resume' : 'Download'}
            </Button>
          )}
        </span>
      </Row>
    </Group>
  )
}

export function DictationPage() {
  const [s, update] = useSettings()
  const api = typeof window !== 'undefined' ? window.helm?.dictation : undefined
  const [status, setStatus] = useState<DictationStatus | null>(null)
  const refresh = useCallback(() => {
    void api?.status(true).then(setStatus).catch(() => undefined)
  }, [api])
  useEffect(() => {
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refresh])
  // Live progress while this page is open.
  useEffect(() => api?.onModel?.((kind, m) => setStatus((st) => (st ? (kind === 'speech' ? { ...st, model: m } : { ...st, smartModel: m, smart: m.state === 'ready' ? 'available' : st.smart }) : st))), [api])
  const d = s.dictation
  const set = (patch: Partial<typeof d>) => update((x) => ({ ...x, dictation: { ...x.dictation, ...patch } }))
  const smartNote = isWin()
    ? status?.smart === 'available'
      ? 'Tidies longer dictations with a small AI model on this PC. Nothing leaves your computer.'
      : status?.smartModel
        ? 'Download the smart formatting model below to turn this on. Until then you get the instant clean-up only.'
        : 'This processor is too old for the smart formatting model, so you get the instant clean-up only.'
    : status?.smart === 'off'
      ? 'Apple Intelligence is off, so you get the instant clean-up only. Turn it on in System Settings for the smart pass.'
      : status?.smart === 'not-ready'
        ? "Apple's model is still downloading. Until it is ready you get the instant clean-up only."
        : status?.smart === 'unsupported'
          ? "This computer does not have Apple's on-device model, so you get the instant clean-up only."
          : "Uses Apple's on-device model; nothing leaves your Mac."
  const micOk = status?.mic === 'granted' || status?.mic === 'not-needed'
  return (
    <Page title="Dictation" description="Talk instead of typing. Words appear in the message box as you speak, on this computer, for free, with no API key. Your voice is never sent anywhere.">
      <Group footer={status && !status.available ? status.reason : undefined}>
        <Row id="dictation-on" label="Dictation" hint="Shows the mic button in the message box and turns on the hold-to-talk shortcut.">
          <Switch label="Dictation" checked={d.enabled && status?.available !== false} disabled={status?.available === false} onChange={(enabled) => set({ enabled })} />
        </Row>
        <Row id="dictation-language" label="Language" hint={isWin() ? 'Automatic works out which language you are speaking each time. English is the most accurate; Slovak is rough with this speech model.' : "Automatic follows your Mac's language list. Slovak's speech model downloads once the first time you use it."}>
          <Select label="Language" value={d.language} onChange={(language) => set({ language })} options={DICTATION_LANGUAGES} />
        </Row>
      </Group>
      <Group title="While you talk" footer="Say “new line”, “comma” or “question mark”, “first … second … third” for a list, “no wait” to correct yourself, and “send it” at the very end to send.">
        <Row id="dictation-auto-send" label="Send automatically when I stop dictating" hint="Sends when you tap Stop or let go of the shortcut. Off: the words wait in the message box for you to check.">
          <Switch label="Send automatically when I stop dictating" checked={d.autoSend} onChange={(autoSend) => set({ autoSend })} />
        </Row>
        <Row id="dictation-smart" label="Smart formatting" hint={smartNote}>
          <Switch label="Smart formatting" checked={d.smart && (status == null || status.smart === 'available')} disabled={status != null && status.smart !== 'available'} onChange={(smart) => set({ smart })} />
        </Row>
      </Group>
      <WordList fixes={d.corrections} onChange={(corrections) => set({ corrections })} />
      {status?.model && (
        <ModelRow
          kind="speech"
          model={status.model}
          api={api}
          title="Speech model"
          label="Whisper base"
          readyHint={`${SPEECH_MODEL_MB} MB, on this PC. Tinihero uses it to turn your voice into text and nothing leaves this computer.`}
          offer={`About ${SPEECH_MODEL_MB} MB, downloaded once. After that your voice stays on this PC.`}
          footer="Downloads from Hugging Face, the official home of the Whisper models, and is checked against its published checksum."
        />
      )}
      {status?.smartModel && (
        <ModelRow
          kind="smart"
          model={status.smartModel}
          api={api}
          title="Smart formatting model"
          label={SMART_MODEL_LABEL}
          readyHint={`${Math.round(status.smartModel.total / 1_000_000)} MB, on this PC. It tidies longer dictations a moment after you stop talking.`}
          offer={`Optional, about ${Math.round(status.smartModel.total / 1_000_000)} MB, downloaded once. Without it you still get the instant clean-up.`}
          footer="Downloads from the model maker's page on Hugging Face and is checked against its published checksum. It runs on this PC only."
        />
      )}
      {status?.available !== false && !isWin() && (
        <Group
          title="Permission"
          action={
            status && !micOk ? (
              <Button tone="primary" onClick={() => void api?.openPrivacy('mic').then(refresh)}>
                Open System Settings
              </Button>
            ) : undefined
          }
          footer="macOS lists Tinihero's helper as “Tinihero Dictation”. The permission stays when Tinihero updates."
        >
          <Row id="dictation-mic" label="Microphone" hint="Used only while you dictate.">
            <span data-dictation-perm="mic">
              <StatusText ok={status ? micOk : null}>{status ? permText[status.mic] : 'Checking'}</StatusText>
            </span>
          </Row>
          {status?.speech && status.speech !== 'not-needed' && (
            <Row id="dictation-speech" label="Speech Recognition" hint="Needed on this version of macOS. Runs on this Mac only.">
              <StatusText ok={status.speech === 'granted'}>{permText[status.speech]}</StatusText>
            </Row>
          )}
        </Group>
      )}
      {isWin() && status?.available !== false && (
        <Group
          title="Permission"
          action={
            status && !micOk ? (
              <Button tone="primary" onClick={() => void api?.openPrivacy('mic').then(refresh)}>
                Open Windows Settings
              </Button>
            ) : undefined
          }
          footer="In Windows Settings > Privacy & security > Microphone, turn on Microphone access and “Let desktop apps access your microphone”."
        >
          <Row id="dictation-mic" label="Microphone" hint="Used only while you dictate.">
            <span data-dictation-perm="mic">
              <StatusText ok={status ? micOk : null}>{status ? permText[status.mic] : 'Checking'}</StatusText>
            </span>
          </Row>
        </Group>
      )}
    </Page>
  )
}
