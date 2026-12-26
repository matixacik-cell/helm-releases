/**
 * Google's own error words (from Antigravity CLI, Google's servers, or the old Gemini CLI)
 * -> one plain line that says what happened and what to do. Pure (unit-tested).
 *
 * The words come from agy 1.5.23's own messages and changelog ("You are not logged into
 * Antigravity", "Authentication required", "You have exhausted your quota on this model.",
 * "Your organization's prepaid balance is insufficient", "Sign-in update needed", 503
 * MODEL_CAPACITY_EXHAUSTED, 403 account suspension) and from Gemini CLI's shutdown message.
 */

/** Where the user puts a Gemini API key instead (Helm runs it on its own engine). */
const KEY_ROUTE = 'Settings > Subscriptions > Google AI > Settings'
const CONNECT = 'Settings > Subscriptions > Google AI > Add account'

export function googleProblem(raw: string, where: 'signin' | 'chat' = 'chat'): string | undefined {
  const m = raw.trim()
  if (!m) return undefined
  // The old Gemini CLI, signed in with a personal Google account, after.
  if (/no longer supported for gemini code assist|migrate to the antigravity/i.test(m))
    return `Google stopped Gemini CLI for personal Google accounts and moved Google AI plans to its Antigravity CLI. Tinihero now uses Antigravity: press Connect (${CONNECT}) to set it up.`
  if (/prepaid (balance|wallet)/i.test(m)) return "Your organization's prepaid Gemini balance is empty. Ask your admin to add funds, or use a Gemini API key instead (" + KEY_ROUTE + ').'
  // Google's servers are full right now: not the user's limit.
  if (/model_capacity_exhausted|capacity|\b503\b|overloaded|unavailable/i.test(m) && !/quota/i.test(m))
    return "Google's Gemini servers are busy right now. That is on Google's side, not your plan or Tinihero. Wait a minute and try again, or pick another model."
  if (/weekly/i.test(m) && /quota|limit/i.test(m))
    return "This Google account used up its weekly Antigravity allowance. That is Google's limit, not Tinihero's. It comes back when the week resets; until then use a Gemini API key (" + KEY_ROUTE + ').'
  if (/spend.?cap/i.test(m)) return "This Google account reached the spending cap it set for AI credits. Raise the cap in your Google account, or wait for the plan's allowance to come back."
  if (/resource.?(has been )?exhausted|exhausted your quota|quota|rate.?limit|too many requests|\b429\b|usage limit/i.test(m))
    return where === 'signin'
      ? "Google says this Google account is over its Gemini limit right now. That is Google's limit, not Tinihero's. Wait a few minutes and press Connect again. If it keeps saying this, the account's daily allowance is used up: try again tomorrow, or use a Gemini API key instead."
      : "Your Google AI plan hit its Gemini limit for now. That is Google's limit, not Tinihero's. Wait a while and try again, pick another model, or use a Gemini API key (" + KEY_ROUTE + ').'
  if (/suspend|appeal|account (is )?(disabled|banned)/i.test(m))
    return 'Google has blocked this Google account from Antigravity. Sign in to antigravity.google with that account to see why and to appeal.'
  if (/not (available|supported) (in|for) your (country|region|location)|unsupported (country|region|location)|location is not supported/i.test(m))
    return "Google does not offer Antigravity in your country yet, so a Google AI plan can't be used here. A Gemini API key may still work (" + KEY_ROUTE + ').'
  if (/not eligible|ineligible|age requirement|under 18/i.test(m))
    return "Google says this Google account can't use Antigravity (for example a school, work or under-18 account). Sign in with another Google account, or use a Gemini API key (" + KEY_ROUTE + ').'
  if (/sign-?in update needed|missing (a )?(newly )?required (scope|permission)|lacks? (the )?required scopes?|insufficient.?scope/i.test(m))
    return `Google needs you to sign in once more (Antigravity asks for a new permission). Press Disconnect, then Connect (${CONNECT}).`
  if (/access_denied|cancel+ed (in|by) the (browser|user)|sign-?in (was )?cancel+ed/i.test(m)) return 'The Google sign-in was cancelled in the browser. Press Connect to try again.'
  if (/not logged into antigravity|authentication required|unauthenticated|invalid_grant|\b401\b|token (has )?(expired|been revoked)|log ?in again|sign in again/i.test(m))
    return where === 'signin' ? 'Google did not finish signing you in. Press Connect to try again.' : `Antigravity is not signed in to Google any more. Sign in again: ${CONNECT}.`
  return undefined
}
