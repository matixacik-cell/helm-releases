import { DOT_NAME } from '@shared/edition'

/** Wire settings for Dot chats on DeepSeek Chat Completions. */
export const DEEPSEEK_DOT_EXTENSION_SOURCE = `// Written by Tinihero.
const SMALL_TALK = /^(?:(?:hi|hey|hello|good (?:morning|afternoon|evening)|thanks|thank you|okay|ok|got it|how are you|who are you|what model are you)(?:[.!?,]+| )?){1,2}$/i;
const MEMORY_END = /\\n\\[\\/(?:Dot|Hero) memory\\]\\n\\n/;
const TOOL_ROUNDS_LIMIT = 24;
const TOOL_TEXT_LIMIT = 12000;
const toolDescriptions = {
  read: "Read a file. Page through long files with offset and limit.",
  bash: "Run a shell command. Prefer the dedicated tools for files.",
  edit: "Replace exact text in a file. Read first and use unique matches.",
  write: "Write a file, replacing its existing content.",
  grep: "Find text in files.",
  find: "Find files by glob.",
  ls: "List directory entries."
};
function boundedText(text) {
  if (text.length <= TOOL_TEXT_LIMIT) return text;
  return text.slice(0, 9000) + "\\n[Middle omitted. Read a smaller range for details.]\\n" + text.slice(-3000);
}

export default function (pi) {
  let short = false;
  let rounds = 0;
  let lastBatch = "";
  let repeats = 0;
  let checking = false;
  let setup = false;
  let nudged = false;
  let asked = false;
  pi.on("before_agent_start", (event) => {
    if (event.messageType === "custom") return;
    const raw = typeof event.prompt === "string" ? event.prompt : "";
    const user = /^\\[(?:Dot|Hero) memory\\]\\n/.test(raw) ? raw.split(MEMORY_END).at(-1) : raw;
    const prompt = user.startsWith("(Note from Tinihero: the server reports the model ") ? user.split("\\n\\n").slice(1).join("\\n\\n") : user;
    short = SMALL_TALK.test(prompt.trim()) && !event.images?.length;
    setup = process.env.HELM_DOT_SETUP === "1" && !short && pi.getActiveTools().includes("dot_setup")
      && !/^\\((?:(?:Dot|Hero) trigger:|Message from |Group message in )/.test(prompt);
    nudged = false;
    asked = false;
    rounds = 0;
    lastBatch = "";
    repeats = 0;
    checking = false;
  });
  // A tool call alone proves nothing: validation may have failed. Count the
  // actual receipt, including the shell and legacy propose-setup paths.
  pi.on("tool_result", (event) => {
    if (!setup || event.isError || !["dot_setup", "bash"].includes(event.toolName)) return;
    if (event.toolName === "dot_setup" && event.input?.cards?.length) asked = true;
    if (event.toolName === "bash" && event.content.some((part) => part.type === "text" && /The cards are on your owner|\\[helm-dot-setup\\]/.test(part.text))) asked = true;
  });
  pi.on("message_end", ({ message }) => {
    if (!setup || asked || message.role !== "assistant" || message.stopReason !== "stop") return;
    if (message.content.some((part) => part.type === "toolCall")) return;
    asked = message.content.some((part) => part.type === "text" && /[?？؟]/.test(part.text));
    if (nudged && !asked) {
      // No more retries. Leave a visible way to continue even after an empty reply.
      const text = "Setup is still open. What should I add or change before we finish?";
      return { message: { ...message, content: [...message.content, { type: "text", text: "\\n\\n" + text }] } };
    }
  });
  pi.on("agent_before_settle", (event) => {
    if (!setup || asked || nudged || checking || event.continue || event.outcome !== "completed") return;
    nudged = true;
    const content = "Setup needs an answer. Call dot_setup now with the job and done together, or one essential question with 2 to 6 choices. No recap.";
    return { entries: [{ type: "custom_message", customType: "helm-dot-setup", content, display: false }], continue: true };
  });
  pi.on("before_provider_request", ({ payload }, ctx) => {
    if (!Array.isArray(payload?.messages)) return;
    const { reasoning_effort, ...request } = payload;
    const enabled = !short || rounds > 0;
    const gateway = ctx.model?.provider === "helm-custom" || ctx.model?.id === "DeepSeek-V4.1-Flash";
    if (gateway) {
      // vLLM and DeepSeek's published chat templates accept enable_thinking.
      request.chat_template_kwargs = { ...payload.chat_template_kwargs, thinking: enabled, enable_thinking: enabled };
    } else {
      request.thinking = { type: enabled ? "enabled" : "disabled" };
      if (enabled) request.reasoning_effort = reasoning_effort ?? "low";
    }
    request.messages = payload.messages.map((message) => {
      if (message.role === "tool" && typeof message.content === "string") {
        return { ...message, content: boundedText(message.content) };
      }
      if (message.role === "assistant") {
        return { ...message, reasoning_content: message.reasoning_content ?? message.reasoning ?? "" };
      }
      return message;
    });
    if (payload.tools?.length) {
      // A greeting keeps the small, stable tool prefix. Real work adds the same
      // native Dot schemas for the entire turn, including every tool receipt.
      const tools = short ? payload.tools.filter((tool) => !tool.function?.name?.startsWith("dot_")) : payload.tools;
      request.tools = tools.map((tool) => {
        const name = tool.function?.name;
        return Object.hasOwn(toolDescriptions, name)
          ? { ...tool, function: { ...tool.function, description: toolDescriptions[name] } }
          : tool;
      });
      const tail = request.messages.at(-1);
      const lastCall = tail?.role === "tool" ? request.messages.findLast((message) => message.role === "assistant") : undefined;
      const batch = lastCall?.tool_calls?.map((call) => call.function).map(JSON.stringify).sort().join("\\n");
      if (batch) {
        repeats = batch === lastBatch ? repeats + 1 : 1;
        lastBatch = batch;
      }
      checking = repeats >= 3 || rounds >= TOOL_ROUNDS_LIMIT;
      if (checking) request.tool_choice = "none";
    }
    rounds++;
    return request;
  });
  pi.on("tool_call", () => {
    if (checking) return { block: true, terminate: true, reason: "This ${DOT_NAME.Dot} reached its tool limit. Split the task into smaller steps." };
  });
}
`
