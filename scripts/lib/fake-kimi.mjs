#!/usr/bin/env node
/** FakeKimi: Moonshot's Kimi Code CLI stand-in for tests (see fake-acp.mjs). HELM_KIMI_PATH points here. */
import { runFakeAcp } from './fake-acp.mjs'
await runFakeAcp('kimi')
