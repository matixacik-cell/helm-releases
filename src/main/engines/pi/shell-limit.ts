/**
 * Pi's bash tool waits forever unless a time limit is passed. Claude Code's shell tool has a default
 * limit of 2 minutes and the AI may ask for up to 10; this extension makes Pi behave the same, by
 * filling in `timeout` before each command runs (Pi kills the whole process tree at that limit, on
 * Windows too). The AI is told plainly that the step was cut off, so it can carry on.
 *
 * Helm's own waiting tools (a computer step behind an approval card) can
 * rightly take long and stop themselves, so they get a long limit instead of the default.
 *
 * A page check (the taste skill's Chrome scripts) gets 5 minutes, never more: it stops itself when Chrome crashes or
 * hangs, so a longer wait only freezes the chat (a 600-second ask once held a frozen check for minutes).
 *
 * The words must keep matching `cutOffLabel` in @shared/step-titles (shell-limit.test.ts checks it).
 */
export const SHELL_LIMIT_EXTENSION_FILE = 'helm-shell-limit.js'
export const SHELL_LIMIT_DEFAULT_S = 120
export const SHELL_LIMIT_MAX_S = 600
/** A page check: its own limit, asked or not (a full check of five widths takes 2 to 4 minutes on a busy Mac). */
export const SHELL_LIMIT_PAGE_CHECK_S = 300
/** Longer than the longest limit a Helm tool sets for itself (30 minutes). */
export const SHELL_LIMIT_WAITER_S = 1860

export const SHELL_LIMIT_NOTE_PI =
  'A shell command is cut off after 2 minutes. For longer work pass `timeout` in seconds (at most 600); run a server or watcher in the background with `&`.'

export const SHELL_LIMIT_EXTENSION_SOURCE = `// Written by Tinihero. Every shell command gets a time limit, so no step can hang forever.
const DEFAULT_S = Number(process.env.HELM_SHELL_LIMIT_S) > 0 ? Number(process.env.HELM_SHELL_LIMIT_S) : ${SHELL_LIMIT_DEFAULT_S};
const MAX_S = ${SHELL_LIMIT_MAX_S};
const WAITER_S = ${SHELL_LIMIT_WAITER_S};
const WAITER = /^\\s*(?:helm-computer|helm-browser\\s+needs-you)(?:\\s|$)/;
const PAGE_CHECK_S = ${SHELL_LIMIT_PAGE_CHECK_S};
const PAGE_CHECK = /\\b(?:consistency|gate)\\.mjs\\b|skills[\\\\/]taste\\b.*\\.mjs\\b/;
const TIMED_OUT = /Command timed out after [\\d.]+ seconds\\s*$/;
function label(seconds) {
  const s = Math.round(seconds);
  const when = s < 60 ? s + "s" : s % 60 === 0 ? s / 60 + "m" : Math.floor(s / 60) + "m " + (s % 60) + "s";
  return "Cut off after " + when + ": it stopped responding";
}
export default function (pi) {
  const limits = new Map();
  pi.on("tool_call", async (event) => {
    if (event.toolName !== "bash") return undefined;
    const input = event.input || {};
    const asked = typeof input.timeout === "number" && Number.isFinite(input.timeout) && input.timeout > 0 ? input.timeout : 0;
    const command = String(input.command || "");
    const limit = WAITER.test(command) ? Math.max(asked, WAITER_S) : PAGE_CHECK.test(command) ? Math.min(asked || PAGE_CHECK_S, PAGE_CHECK_S) : Math.min(asked || DEFAULT_S, MAX_S);
    input.timeout = limit;
    limits.set(event.toolCallId, { limit, page: !WAITER.test(command) && PAGE_CHECK.test(command) });
    return undefined;
  });
  pi.on("tool_result", async (event) => {
    if (event.toolName !== "bash") return undefined;
    const { limit, page } = limits.get(event.toolCallId) || {};
    limits.delete(event.toolCallId);
    if (!event.isError || !limit) return undefined;
    const parts = Array.isArray(event.content) ? event.content : [];
    const text = parts.map((b) => (b && b.type === "text" ? String(b.text || "") : "")).join("");
    const hit = TIMED_OUT.exec(text);
    if (!hit) return undefined;
    const before = text.slice(0, hit.index).replace(/\\s+$/, "");
    const told = label(limit) + ". The command and everything it started were stopped, and its work may be unfinished. " + (page ? "A page check gets " + PAGE_CHECK_S + " seconds at most: run it once more with --quick, or on fewer widths, and say in your report what was not checked." : "Carry on: try another way, run it in the background with &, or pass a longer timeout (at most " + MAX_S + " seconds).");
    return { content: [{ type: "text", text: (before ? before + "\\n\\n" : "") + told }], isError: true };
  });
}
`
