/**
 * Subagents for Pi chats (DeepSeek and every API key model), like the ones Claude and ChatGPT bring themselves
 * (docs/HANDOFF-subagents.md). Pi 1.5.1 has none built in; the idea of a second `pi` process per task is from its own
 * example extension (examples/extensions/subagent, MIT), rewritten here for the one thing Tinihero needs.
 *
 * One tool, `Agent`. Each call starts Pi once more with the chat's own launch (`subagentArgs`: the same model, effort,
 * folder, access and Tinihero's own extensions, so the shell guard, file locks, time limits and "Ask for approval" hold
 * by themselves), in RPC mode, so a question for the user goes through to the chat. It has no session file and no
 * `Agent` tool of its own. The connectors, computer use and the other MCP tools stay with the chat.
 *
 * Only in normal chats: not in plan mode, a chat that only reads, a Hero's chat or the cage (chat.ts, buildPiArgs).
 */
import { STALL_CUT_MS } from '../../turn-watch'

export const SUBAGENT_EXTENSION_FILE = 'helm-subagent.js'
/** The name Claude's own has: the chat draws both the same way (`isSubagent` in lib/timeline.ts). */
export const SUBAGENT_TOOL = 'Agent'
/** More wait for a free place. */
export const SUBAGENTS_AT_ONCE = 4
/** A longer report is cut: it goes into the chat's own context. */
export const SUBAGENT_REPORT_MAX = 40_000

export const SUBAGENT_DESCRIPTION =
  `Hand one task to a subagent: a second copy of you, in the same folder, that starts without this conversation and sends back one report. For a bigger separate piece of work, or several at once (call it several times in one message; ${SUBAGENTS_AT_ONCE} run at a time). Never let two edit the same file. Small things you do yourself.`

export const SUBAGENT_NOTE = `## You are a subagent
Another AI handed you the task below. Do only that, with read, bash, edit, write, grep, find and ls: the mcp__* tools, helm-plan, helm-automation and subagents are not here. You cannot ask anything. Your last message is your report and all the other AI gets to see: what you found or changed, with the file paths, short.`

/** The chat's own launch, made into a subagent's (self-contained: embedded below). */
export function subagentArgs(argv: readonly string[], tools: readonly string[], note: string): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!
    // Pi's `--no-...` flags stand alone, every other one Tinihero passes has a value.
    if (flag.startsWith('--no-')) {
      out.push(flag)
      continue
    }
    const value = argv[++i] ?? ''
    if (flag === '--session' || flag === '--fork') continue
    if (flag === '--extension' && (value.startsWith('builtin:') || /helm-(?:mcp|subagent)\.js$/.test(value))) continue
    out.push(flag, flag === '--tools' ? value.split(',').filter((t) => tools.includes(t)).join(',') : value)
  }
  return [...out, '--no-session', '--append-system-prompt', note]
}

export const subagentExtensionSource = (tools: readonly string[]): string => `// Written by Tinihero. One tool, Agent: a second Pi does one task and reports back.
import { spawn } from "node:child_process";
const argsFor = ${subagentArgs.toString()};
const TOOLS = ${JSON.stringify(tools)};
const NOTE = ${JSON.stringify(SUBAGENT_NOTE)};
const AT_ONCE = ${SUBAGENTS_AT_ONCE};
const REPORT_MAX = ${SUBAGENT_REPORT_MAX};
// A request that stays silent: Tinihero's own silence clock sees only the running step, so this one watches inside it.
const STALL_MS = Number(process.env.HELM_STALL_MS) > 0 ? Number(process.env.HELM_STALL_MS) : ${STALL_CUT_MS};
const STOPPED = "Stopped by the user.";
const live = new Set();
const waiting = [];
let running = 0;
let count = 0;

function kill(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
    return;
  }
  // Pi ends the commands it started on SIGTERM.
  child.kill("SIGTERM");
  setTimeout(() => child.kill("SIGKILL"), 2000).unref();
}

/** A free place, or false when it was stopped while it waited. */
function place(signal) {
  if (signal && signal.aborted) return Promise.resolve(false);
  if (running < AT_ONCE) {
    running++;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const next = () => {
      if (signal) signal.removeEventListener("abort", stop);
      running++;
      resolve(true);
    };
    const stop = () => {
      const i = waiting.indexOf(next);
      if (i >= 0) waiting.splice(i, 1);
      resolve(false);
    };
    waiting.push(next);
    if (signal) signal.addEventListener("abort", stop, { once: true });
  });
}
function leave() {
  running--;
  const next = waiting.shift();
  if (next) next();
}

function run(toolCallId, task, signal, onReply, ctx) {
  return new Promise((resolve) => {
    const env = { ...process.env, HELM_CHAT_ID: process.env.HELM_CHAT_ID + "-agent-" + ++count };
    // The checklist on screen is the chat's own.
    delete env.HELM_PLAN_FILE;
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
    const child = spawn(process.execPath, [process.argv[1], ...argsFor(process.argv.slice(2), TOOLS, NOTE)], { cwd: process.cwd(), env, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
    live.add(child);
    const gone = new AbortController();
    let report = "";
    let error = "";
    let outcome;
    let busy = 0;
    let quiet;
    const finish = (result) => {
      if (outcome) return;
      outcome = result;
      clearTimeout(quiet);
      child.stdin.end();
      if (result.error) kill(child);
      else setTimeout(() => kill(child), 2000).unref();
    };
    const watch = () => {
      clearTimeout(quiet);
      if (!outcome && !busy) quiet = setTimeout(() => finish({ error: "The AI service stopped answering." }), STALL_MS);
    };
    const send = (command) => {
      if (child.stdin.writable) child.stdin.write(JSON.stringify(command) + "\\n");
    };
    const stop = () => finish({ error: STOPPED });
    const end = () => {
      if (!live.delete(child)) return;
      gone.abort();
      if (signal) signal.removeEventListener("abort", stop);
      finish({ error: error || "The subagent ended before it was done." });
      resolve(outcome);
    };
    const onEvent = async (ev) => {
      if (ev.type === "extension_ui_request") {
        if (!["confirm", "select", "input", "editor"].includes(ev.method)) return;
        let ask;
        try {
          ask = ev.method === "confirm" ? JSON.parse(ev.message) : undefined;
        } catch {}
        if (!ask) return send({ type: "extension_ui_response", id: ev.id, cancelled: true });
        // Its question becomes the chat's own card.
        busy++;
        watch();
        const confirmed = await ctx.ui.confirm(ev.title, JSON.stringify({ ...ask, toolCallId }), { signal: gone.signal });
        busy--;
        watch();
        return send({ type: "extension_ui_response", id: ev.id, confirmed });
      }
      if (ev.type === "tool_execution_start") busy++;
      if (ev.type === "tool_execution_end") busy--;
      watch();
      if (ev.type === "response" && ev.success === false) finish({ error: String(ev.error || "Pi refused the task.") });
      if (ev.type === "message_end" && ev.message && ev.message.role === "assistant") {
        const { content, ...reply } = ev.message;
        onReply(reply);
        error = reply.stopReason === "error" || reply.stopReason === "aborted" ? String(reply.errorMessage || "unknown error") : "";
        const text = (Array.isArray(content) ? content : []).map((b) => (b.type === "text" ? b.text : "")).join("").trim();
        if (text) report = text;
      }
      if (ev.type === "agent_settled") finish(error ? { error } : { report });
    };
    child.on("error", end);
    child.on("exit", end);
    child.stdin.on("error", () => {});
    let rest = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      const lines = (rest + chunk).split("\\n");
      rest = lines.pop();
      for (const line of lines) {
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        void onEvent(ev);
      }
    });
    if (signal) signal.addEventListener("abort", stop, { once: true });
    watch();
    send({ id: "task", type: "prompt", message: task });
  });
}

export default function (pi) {
  const stopAll = () => live.forEach(kill);
  pi.on("session_shutdown", stopAll);
  process.on("exit", stopAll);
  // A tool's own answer cannot say that it failed: this can.
  pi.on("tool_result", (event) => (event.toolName === ${JSON.stringify(SUBAGENT_TOOL)} && event.details && event.details.error ? { isError: true } : undefined));
  pi.registerTool({
    name: ${JSON.stringify(SUBAGENT_TOOL)},
    label: "Subagent",
    description: ${JSON.stringify(SUBAGENT_DESCRIPTION)},
    parameters: {
      type: "object",
      properties: {
        description: { type: "string", description: "The task in 3 to 6 words, shown to the user" },
        prompt: { type: "string", description: "The whole task: everything it must know, and what to report" }
      },
      required: ["description", "prompt"]
    },
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      let result = { error: STOPPED };
      if (await place(signal)) {
        try {
          result = await run(toolCallId, String(params.prompt), signal, (reply) => onUpdate && onUpdate({ content: [], details: { reply } }), ctx);
        } finally {
          leave();
        }
      }
      if (result.error) return { content: [{ type: "text", text: "The subagent did not finish: " + result.error }], details: { error: result.error } };
      const report = result.report || "(It finished without a report.)";
      return { content: [{ type: "text", text: report.length > REPORT_MAX ? report.slice(0, REPORT_MAX) + "\\n\\n[The rest of this report was cut off.]" : report }], details: {} };
    }
  });
}
`
