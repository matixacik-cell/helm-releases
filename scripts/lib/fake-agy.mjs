#!/usr/bin/env node
/** FakeAgy: Google's Antigravity CLI (`agy acp`) stand-in for tests (see fake-acp.mjs). HELM_GEMINI_PATH points here. */
import { runFakeAcp } from './fake-acp.mjs'
await runFakeAcp('gemini')
