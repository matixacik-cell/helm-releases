#!/usr/bin/env node
/**
 * The REAL Windows computer helper (helm-tools.exe computer) for a hidden test Helm: a hidden run only takes a helper
 * named in HELM_COMPUTER_HELPER, and that one is started without arguments. HELM_COMPUTER_FAKE_EXE = helm-tools.exe.
 * It types and clicks for real, so it runs on GitHub's Windows machine only.
 */
import { spawn } from 'node:child_process'

if (process.platform !== 'win32' || !process.env.HELM_COMPUTER_FAKE_EXE) process.exit(2)
const child = spawn(process.env.HELM_COMPUTER_FAKE_EXE, ['computer'], { stdio: 'inherit', windowsHide: true })
child.on('exit', (code) => process.exit(code ?? 1))
child.on('error', () => process.exit(1))
