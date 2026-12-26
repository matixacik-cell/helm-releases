import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SECRET_REFUSAL, resolveTalkPath, secretRefusal } from './talk-rules'

describe('where a spoken path points', () => {
  it('absolute, ~, relative to the chat folder', () => {
    expect(resolveTalkPath('/a/b.pdf', '/chat', '/home/me', posix)).toBe('/a/b.pdf')
    expect(resolveTalkPath('~/docs/b.pdf', '/chat', '/home/me', posix)).toBe('/home/me/docs/b.pdf')
    expect(resolveTalkPath('~', '/chat', '/home/me', posix)).toBe('/home/me')
    expect(resolveTalkPath('docs/b.pdf', '/chat', '/home/me', posix)).toBe('/chat/docs/b.pdf')
    expect(resolveTalkPath('"docs/my b.pdf"', '/chat', '/home/me', posix)).toBe('/chat/docs/my b.pdf')
  })
  it('Windows backslash paths', () => {
    expect(resolveTalkPath('C:\\Users\\me\\rules.pdf', 'C:\\chat', 'C:\\Users\\me', win32)).toBe('C:\\Users\\me\\rules.pdf')
    expect(resolveTalkPath('~\\docs\\rules.pdf', 'C:\\chat', 'C:\\Users\\me', win32)).toBe('C:\\Users\\me\\docs\\rules.pdf')
    expect(resolveTalkPath('docs\\rules.pdf', 'C:\\chat', 'C:\\Users\\me', win32)).toBe('C:\\chat\\docs\\rules.pdf')
  })
})

describe('what is never saved', () => {
  const blocked = ['/data/Helm', '/home/me/Helm/Knowledge']
  it.each([
    '/p/.env', '/p/.env.local', '/p/.envrc', '/p/app.vars', '/p/.dev.vars', '/p/server.pem', '/p/server.key', '/p/cert.p12', '/p/cert.pfx',
    '/h/id_rsa', '/h/id_rsa.pub', '/h/id_ed25519', '/p/credentials.json', '/h/.claude/.credentials.json', '/p/.secrets', '/p/Secrets.yaml', '/p/app.sqlite', '/p/app.db', '/p/data.sqlite3-wal', '/p/old.mdb', '/p/vault.kdbx', '/p/client_secret.json', '/p/client_secret_1234.apps.googleusercontent.com.json', '/p/Client-Secret.JSON', '/p/service-account.json', '/p/my_serviceaccount-prod.json', 'C:\\p\\service_account.json',
    '/h/.ssh/config', '/h/.aws/config', '/h/.gnupg/pubring.txt', '/h/Library/Keychains/login.txt', '/data/Helm/settings.json', '/home/me/Helm/Knowledge/Other/files/a.md',
    'C:\\Users\\me\\.ssh\\config', 'C:\\p\\.env'
  ])('%s', (file) => {
    expect(secretRefusal(file, blocked)).toBe(SECRET_REFUSAL)
  })
  it.each(['/p/rules.pdf', '/p/notes.md', '/p/keys-to-success.md', '/p/environment.txt', '/p/database-design.md', '/h/Library/Fonts/a.txt', '/p/client_secret_notes.txt', '/p/service-account-guide.md'])('%s is fine', (file) => {
    expect(secretRefusal(file, blocked)).toBeUndefined()
  })
  it('a link cannot hide a key', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'helm-kb-rules-'))
    try {
      mkdirSync(join(tmp, '.ssh'))
      writeFileSync(join(tmp, '.ssh', 'id_rsa'), 'private')
      symlinkSync(join(tmp, '.ssh', 'id_rsa'), join(tmp, 'notes.txt'))
      expect(secretRefusal(join(tmp, 'notes.txt'), [])).toBe(SECRET_REFUSAL)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
