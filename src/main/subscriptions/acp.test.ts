/**
 * What Helm reads from Antigravity CLI's real signed-in session/new answer (agy 1.5.23, a
 * Google AI Pro trial, recorded by scripts/probe-agy.mjs), and Google's error words.
 */
import { describe, expect, it } from 'vitest'
import { ACP_DEFS, acpConfigOption, acpEffortChoice, acpModels } from './acp'
import { googleProblem } from './google-errors'

const REAL = {
  sessionId: 's-1',
  models: {
    availableModels: [
      { modelId: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
      { modelId: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
      { modelId: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
      { modelId: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' }
    ],
    currentModelId: 'gemini-4-hydrogen-high'
  },
  configOptions: [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'gemini-4-hydrogen', options: [{ value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }] },
    {
      id: 'thought_level',
      name: 'Thinking Level',
      category: 'thought_level',
      type: 'select',
      currentValue: 'high',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'Extra' }
      ]
    },
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default' }, { value: 'accept-edits' }, { value: 'auto' }, { value: 'plan' }] }
  ],
  _meta: { antigravity: { tier: { name: 'Google AI Pro · Trial', id: 'g1-pro-tier', upgradeUri: 'https://antigravity.google/g1-upgrade' } } }
}

describe("agy's real session/new", () => {
  it('the menu gets the base models (not one row per thinking level)', () => {
    expect(acpModels(REAL)).toEqual([{ id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', hint: 'From your plan', efforts: ['low', 'medium', 'high', 'xhigh'] }])
  })
  it('the plan name, and no invented account (agy names no email)', () => {
    expect(ACP_DEFS.gemini.plan!(REAL)).toBe('Google AI Pro · Trial')
    expect(ACP_DEFS.gemini.account({}, REAL)).toBeNull()
  })
  it("Tinihero's effort -> the Thinking level; the mode option is found", () => {
    expect(acpEffortChoice(REAL, 'medium')).toEqual({ configId: 'thought_level', value: 'medium' })
    expect(acpEffortChoice(REAL, 'max')).toEqual({ configId: 'thought_level', value: 'xhigh' })
    expect(acpEffortChoice(REAL, undefined)).toBeUndefined()
    expect(acpEffortChoice({}, 'high')).toBeUndefined()
    expect(acpConfigOption(REAL, 'mode')?.id).toBe('mode')
  })
  it('Copilot-style answers (models only) still list their models', () => {
    expect(acpModels({ models: { availableModels: [{ modelId: 'auto' }, { modelId: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' }] } }).map((m) => [m.id, m.efforts])).toEqual([['gpt-6.2-astra', []]])
  })
})

describe('googleProblem', () => {
  it("Google's words -> one plain line each", () => {
    expect(googleProblem('This client is no longer supported for Gemini Code Assist for individuals. Please migrate to the Antigravity suite of products.')).toMatch(/^Google stopped Gemini CLI/)
    expect(googleProblem('You have exhausted your quota on this model.')).toMatch(/^Your Google AI plan hit its Gemini limit for now/)
    expect(googleProblem('Resource has been exhausted (e.g. check quota).', 'signin')).toMatch(/^Google says this Google account is over its Gemini limit/)
    expect(googleProblem('You have reached your weekly quota')).toMatch(/weekly Antigravity allowance/)
    expect(googleProblem('503 MODEL_CAPACITY_EXHAUSTED')).toMatch(/^Google's Gemini servers are busy/)
    expect(googleProblem("Your organization's prepaid balance is insufficient. Contact your administrator to add funds.")).toMatch(/prepaid Gemini balance is empty/)
    expect(googleProblem('HTTP 403: This account has been suspended')).toMatch(/^Google has blocked this Google account/)
    expect(googleProblem('User location is not supported for the API use.')).toMatch(/does not offer Antigravity in your country/)
    expect(googleProblem('Sign-in update needed: run /logout and sign in again')).toMatch(/Press Disconnect, then Connect/)
    expect(googleProblem('You are not logged into Antigravity.')).toMatch(/^Antigravity is not signed in to Google any more/)
    expect(googleProblem('Authentication required', 'signin')).toBe('Google did not finish signing you in. Press Connect to try again.')
    expect(googleProblem('something else entirely')).toBeUndefined()
  })
})
