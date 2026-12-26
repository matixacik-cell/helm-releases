/**
 * Helm's update-signing PUBLIC key (Ed25519, SPKI DER, base64).
 *
 * Every update Helm installs must carry an Ed25519 signature made with the
 * matching PRIVATE key, which is never in this repo. src/main/updater/verify.ts checks here.
 * Losing the private key means installed copies can never accept a new update.
 */
export const UPDATE_PUBLIC_KEY = 'MCowBQYDK2VwAyEAR1cMfqrS2k/K495DSq+aIZxmb6sNHLdl9INGLE6bYeU='

/** Where updates come from: the public GitHub repo's newest release (downloads only). */
import { EDITION } from '@shared/edition'
export const UPDATE_FEED_URL = EDITION.updateUrl
