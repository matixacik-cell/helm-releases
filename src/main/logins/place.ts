import { parse } from 'tldts'

// Use the bundled suffix list, including shared hosting domains. Only standard
// HTTPS origins. The helper also checks the host at the instant of typing.
export function site(input: string, address = false): string | undefined {
  if (!input || /[\s\\@]/.test(input) || (address && !/^https:\/\//i.test(input))) return
  try {
    const url = new URL(!address && !input.includes('://') ? 'https://' + input : input)
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return
    const host = url.hostname
    if (!host.split('.').every(s => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))) return
    const info = parse(host, { allowPrivateDomains: true })
    if (!info.domain || info.isIp) return
    return host
  } catch { return }
}

export function matches(saved: string, address: string) {
  const host = site(address, true)
  const expected = site(saved)
  return !!host && !!expected && (host === expected || host.endsWith('.' + expected))
}

export const browser = (id: string) => /safari|chrome|chromium|firefox|browser|msedge|vivaldi|opera|brave|thebrowser|duckduckgo|orion|zen-browser/i.test(id)

// A Windows program is known by its file name. Many apps share these, so no login can belong to one of them.
const sharedPrograms = /^(?:applicationframehost|wwahost|explorer|electron|node|javaw?|pythonw?|py|dotnet|mshta|cmd|powershell|pwsh|windowsterminal|conhost|setup|install(?:er)?|launcher|app)\.exe$/i
/** What a login for this app is saved under: its bundle id, on Windows its program ("canvas.exe"). */
export const programOf = (id: string, platform: NodeJS.Platform = process.platform) => platform === 'win32' && id ? id.toLowerCase() + '.exe' : id
export function bundle(id: string, platform: NodeJS.Platform = process.platform) {
  if (platform === 'win32') return /^[^\\/:*?"<>|\x00-\x1f]+\.exe$/.test(id) && !sharedPrograms.test(id) && !browser(id) ? id : undefined
  return /^[\w-]+(?:\.[\w-]+)+$/.test(id) && !browser(id) ? id : undefined
}
