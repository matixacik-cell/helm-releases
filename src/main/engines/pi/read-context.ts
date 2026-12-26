export const READ_CONTEXT_EXTENSION_FILE = 'helm-read-context.js'

/** Pi keeps its tool results in the transcript. Only remove repeated copies from model requests. */
export const READ_CONTEXT_EXTENSION_SOURCE = `// Written by Tinihero. Keep the first full copy of an unchanged read in the model's context.
export default function (pi) {
  pi.on("context", ({ messages }) => {
    const calls = new Map();
    const fullReads = new Map();
    let replaced = false;
    const context = messages.map((message) => {
      if (message.role === "assistant") {
        for (const part of message.content) {
          if (part.type !== "toolCall" || part.name !== "read") continue;
          const { path, offset, limit } = part.arguments || {};
          if (typeof path === "string") calls.set(part.id, JSON.stringify([path, offset, limit]));
        }
        return message;
      }
      if (message.role !== "toolResult" || message.toolName !== "read") return message;
      const key = calls.get(message.toolCallId);
      if (key === undefined) return message;
      const [part] = message.content;
      // Errors, images and results with metadata may contain new information even if the text repeats.
      if (message.isError || message.details != null || message.content.length !== 1 || part.type !== "text") {
        fullReads.delete(key);
        return message;
      }
      const original = fullReads.get(key);
      if (part.text.length < 4096 || original?.text !== part.text) {
        fullReads.set(key, { text: part.text, id: message.toolCallId });
        return message;
      }
      replaced = true;
      return { ...message, content: [{ type: "text", text: "Unchanged from the earlier read of the same file and range (tool call " + original.id + "). The full text is in that result above." }] };
    });
    if (replaced) return { messages: context };
  });
}
`
