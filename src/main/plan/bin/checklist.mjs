export const checklistTool = {
  name: 'checklist',
  description: 'Replace the chat’s visible checklist. Keep it current during multi-step work.',
  inputSchema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        maxItems: 12,
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', minLength: 1, maxLength: 200 },
            status: { type: 'string', enum: ['pending', 'in_progress', 'done'] }
          },
          required: ['text', 'status'],
          additionalProperties: false
        }
      }
    },
    required: ['steps'],
    additionalProperties: false
  }
}

export function checklistItems(input) {
  const steps = input?.steps
  if (!Array.isArray(steps) || steps.length > 12) return
  const items = []
  for (const [index, step] of steps.entries()) {
    if (typeof step?.text !== 'string' || !step.text.trim() || step.text.length > 200 ||
        !checklistTool.inputSchema.properties.steps.items.properties.status.enum.includes(step.status)) return
    items.push({ id: String(index + 1), text: step.text.trim(), status: step.status })
  }
  return items
}
