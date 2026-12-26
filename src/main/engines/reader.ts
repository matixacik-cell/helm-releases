/** A chat that only reads (the Repo Wiki's page writers): the note it gets, and Pi's extension that keeps it to reading. */
import type { ReaderRole } from '@shared/engine'

export function readerNote(role: ReaderRole): string {
  return [
    '## You only read',
    `- Tinihero started this chat (as "${role.name}") to do ONE task. Do only that task. Do not ask questions: nobody reads this chat until you finish.`,
    '- Your last message is the result.',
    '- You can read and search, but not edit files or run commands.'
  ].join('\n')
}

/** Bash may only run the built-in browser (a bare `helm-browser ...` command); edit/write are not even loaded. */
export const READONLY_EXTENSION_FILE = 'helm-readonly.js'
export const READONLY_EXTENSION_SOURCE = `// Written by Tinihero. A chat that only reads: no edits, no commands (except the built-in browser).
const BROWSER_ONLY = /^helm-browser(\\s+[^;&|\`$<>()\\n\\\\]*)?$/;
export default function (pi) {
  pi.on("tool_call", async (event) => {
    if (event.toolName === "edit" || event.toolName === "write") return { block: true, reason: "This chat only reads: you cannot edit files." };
    if (event.toolName !== "bash") return undefined;
    const cmd = String((event.input || {}).command || "").trim();
    if (BROWSER_ONLY.test(cmd)) return undefined;
    return { block: true, reason: "This chat only reads: you can only read and search (and use helm-browser). Use read, grep, find and ls." };
  });
}
`
