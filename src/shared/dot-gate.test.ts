import { describe, expect, it } from 'vitest'
import { judgeDotCommand, judgeDotTool } from './dot-gate'

describe('dots: sending, posting and spending always ask', () => {
  it('stops email sends, replies and forwards, with who and what in the card', () => {
    const c = judgeDotTool('mcp__gmail__send_message', { to: 'jess@oakandember.example', subject: 'Winter hours', body: 'Hi Jess, the hours are live.' })
    expect(c?.kind).toBe('email')
    expect(c?.title).toBe('Send an email to jess@oakandember.example?')
    expect(c?.detail).toContain('Subject: Winter hours')
    expect(c?.detail).toContain('Hi Jess')
    expect(judgeDotTool('mcp__gmail__reply', { body: 'x' })?.kind).toBe('email')
    expect(judgeDotTool('mcp__claude_ai_Gmail__forward', {})?.kind).toBe('email')
  })

  it('lets drafts, labels and every read run free', () => {
    for (const t of ['mcp__gmail__create_draft', 'mcp__gmail__update_draft', 'mcp__gmail__search_threads', 'mcp__gmail__get_message', 'mcp__gmail__list_labels', 'mcp__gmail__label_thread'])
      expect(judgeDotTool(t, {}), t).toBeNull()
  })

  it('stops chat messages and public posts, lets code, pushes and merges run', () => {
    expect(judgeDotTool('mcp__slack__post_message', { channel: '#general', text: 'hi' })?.kind).toBe('message')
    expect(judgeDotTool('mcp__twilio__create_message', { to: '+1555' })?.kind).toBe('message')
    expect(judgeDotTool('mcp__github__add_issue_comment', { body: 'Fixed' })?.kind).toBe('post')
    expect(judgeDotTool('mcp__github__create_issue', { title: 'x' })?.kind).toBe('post')
    expect(judgeDotTool('mcp__x__create_post', { text: 'hello' })?.kind).toBe('post')
    for (const t of ['mcp__github__create_pull_request', 'mcp__github__merge_pull_request', 'mcp__github__push_files', 'mcp__github__create_branch', 'mcp__vercel__redeploy'])
      expect(judgeDotTool(t, {}), t).toBeNull()
  })

  it('stops spending', () => {
    expect(judgeDotTool('mcp__stripe__create_refund', { amount: 500 })?.kind).toBe('spend')
    expect(judgeDotTool('mcp__stripe__create_payment_link', {})?.kind).toBe('spend')
    expect(judgeDotTool('mcp__stripe__list_invoices', {})).toBeNull()
  })

  it('never judges Tinihero’s own tools or the built-in ones', () => {
    for (const t of ['Bash', 'Edit', 'Write', 'WebFetch', 'mcp__helm-automation__propose_setup', 'mcp__helm-browser__browser_click']) expect(judgeDotTool(t, { text: 'send' }), t).toBeNull()
  })

  it('shell: mail programs, GitHub posts, web hooks and publishing ask; git push and merges do not', () => {
    expect(judgeDotCommand('echo hi | mail -s "Hi" jess@x.example')?.kind).toBe('email')
    expect(judgeDotCommand('gh issue comment 12 --body "Fixed in #13"')?.kind).toBe('post')
    expect(judgeDotCommand('gh pr review 4 --approve')?.kind).toBe('post')
    expect(judgeDotCommand("gh api repos/o/r/issues/3/comments -f body='done'")?.kind).toBe('post')
    expect(judgeDotCommand("curl -X POST https://hooks.slack.com/services/T/B/x -d '{\"text\":\"hi\"}'")?.kind).toBe('message')
    expect(judgeDotCommand('curl https://api.stripe.com/v1/refunds -d charge=ch_1')?.kind).toBe('spend')
    expect(judgeDotCommand('npm publish')?.kind).toBe('post')
    for (const c of ['git push origin main', 'gh pr create --fill', 'gh pr merge 4 --squash', 'gh issue list', 'gh api repos/o/r/issues', 'curl -s https://site.example.com', 'vercel deploy --prod', 'cat mail.txt'])
      expect(judgeDotCommand(c), c).toBeNull()
  })
})
