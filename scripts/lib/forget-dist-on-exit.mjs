/**
 * Side-effect import for scripts that launch dist/mac-arm64/Helm.app: when the script
 * ends, macOS forgets that copy (lsregister -u), so it can never be the Helm a Dock
 * click or `open` starts. See scripts/ls-forget.mjs.
 */
import { forgetOnExit } from '../ls-forget.mjs'

forgetOnExit()
