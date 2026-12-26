import { describe, expect, it } from 'vitest'
import { shortProgram, splitCommand } from './custom'

describe('a program in a few words', () => {
  it('keeps the command and script names, drops paths, flags and hidden values', () => {
    expect(shortProgram('/opt/homebrew/Cellar/node/26.0.0/bin/node /Users/me/helm/scripts/lib/notes-server.mjs --tools=alpha,beta')).toBe('node notes-server.mjs')
    expect(shortProgram('~/bin/github-mcp --token ••••')).toBe('github-mcp')
    expect(shortProgram('npx -y @playwright/mcp@0.0.85')).toBe('npx @playwright/mcp@0.0.85')
    expect(shortProgram('uvx markitdown-mcp==0.0.1a4')).toBe('uvx markitdown-mcp==0.0.1a4')
    expect(shortProgram('C:\\Tools\\node.exe C:\\srv\\x.js')).toBe('node x.js')
    expect(shortProgram('C:\\Program Files\\nodejs\\node.exe C:\\srv\\x.js')).toBe('node x.js')
    expect(shortProgram('C:\\Users\\Ann Lee\\AppData\\npm\\npx.cmd -y @playwright/mcp@0.0.85')).toBe('npx @playwright/mcp@0.0.85')
  })
  it('splits a typed command line, quotes respected', () => {
    expect(splitCommand(`"/a b/node" server.mjs --x 'y z'`)).toEqual({ command: '/a b/node', args: ['server.mjs', '--x', 'y z'] })
    expect(splitCommand('  ')).toBeNull()
    expect(splitCommand('"open')).toBeNull()
  })
})
