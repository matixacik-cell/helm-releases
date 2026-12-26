#!/usr/bin/env node
/** FakeCopilot: GitHub's Copilot CLI stand-in for tests (see fake-acp.mjs). HELM_COPILOT_PATH points here. */
import { runFakeAcp } from './fake-acp.mjs'
await runFakeAcp('copilot')
