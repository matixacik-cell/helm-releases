// Loaded explicitly by Pi only in a Dot chat. Use the same per-chat socket,
// credentials, tool schemas, validation and approvals as helm-browser.
import { callBrowser, connection, toolsFor } from './lib.mjs'
import { DOT_NAME } from './names.mjs'

// The longer marketplace catalogue remains available to MCP. Keep Pi's
// repeated tool descriptions short without changing their arguments.
const brief = {
  dot_create: `Create a named ${DOT_NAME.Dot} with its job (instructions) or marketplace id (market). Ask for missing details first. Max 5.`,
  dot_group: `Message a group of ${DOT_NAME.Dots} by name.`,
  dot_group_create: 'Create a group only when requested.',
  dot_message: `Message another ${DOT_NAME.Dot} by name. Its reply comes back later.`,
  dot_approval: 'Get approval for the exact external action. Proceed only if allowed.'
}

export default function dotTools(pi) {
  if (process.env.HELM_DOT_TOOLS !== '1') return
  const conn = connection(process.env)
  for (const { name, description, inputSchema } of toolsFor(process.env)) {
    if (!name.startsWith('dot_')) continue
    pi.registerTool({
      name, label: name, description: brief[name] ?? description, parameters: inputSchema,
      async execute(_id, args, signal) {
        signal?.throwIfAborted()
        const result = await callBrowser(conn, name, args)
        if (name === 'dot_desktop' && result?.mimeType === 'image/jpeg') {
          return { content: [{ type: 'image', data: result.image, mimeType: result.mimeType },
            { type: 'text', text: `Desktop at ${result.width}×${result.height}. Use these pixel coordinates for clicks.` }] }
        }
        const text = typeof result === 'string' ? result : JSON.stringify(result)
        return { content: [{ type: 'text', text: text ?? 'Done.' }] }
      }
    })
  }
}
