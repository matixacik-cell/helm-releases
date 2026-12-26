import { describe, expect, it } from 'vitest'
import { friendlyPath, updatedWords } from './api'

describe('friendlyPath', () => {
  it('turns the user\'s home into ~', () => {
    expect(friendlyPath('/Users/you/Clients/bakery')).toBe('~/Clients/bakery')
    expect(friendlyPath('C:\\Users\\you\\Sites\\bakery')).toBe('~\\Sites\\bakery')
  })
  it('keeps the last folders of a deep path', () => {
    expect(friendlyPath('/Users/you/Helm/Chats/2026-11-07/bakery-landing-page/site', 32)).toBe('~/…/bakery-landing-page/site')
    expect(friendlyPath('/private/var/folders/sx/97t21t2d30xdp/T/helm-e2e-sites-x/bakery-vite')).toBe('/…/helm-e2e-sites-x/bakery-vite')
  })
  it('never cuts the folder name itself', () => {
    expect(friendlyPath('/Users/you/a/very-long-folder-name-for-a-client-website-project', 20)).toBe('~/…/very-long-folder-name-for-a-client-website-project')
  })
})

describe('updatedWords', () => {
  const now = Date.UTC(2026, 11, 22)
  const DAY = 86_400_000
  it('says how long ago in whole words', () => {
    expect(updatedWords(now - 20_000, now)).toBe('Updated just now')
    expect(updatedWords(now - 60_000, now)).toBe('Updated 1 minute ago')
    expect(updatedWords(now - 5 * 3_600_000, now)).toBe('Updated 5 hours ago')
    expect(updatedWords(now - 50 * DAY, now)).toBe('Updated 50 days ago')
    expect(updatedWords(now - 100 * DAY, now)).toBe('Updated 3 months ago')
    expect(updatedWords(now - 800 * DAY, now)).toBe('Updated 2 years ago')
  })
  it('says nothing when Tinihero does not know', () => {
    expect(updatedWords(undefined, now)).toBeNull()
    expect(updatedWords(0, now)).toBeNull()
  })
})
