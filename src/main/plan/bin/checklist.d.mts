import type { TodoItem } from '@shared/engine'

export const checklistTool: { name: string; description: string; inputSchema: object }
export function checklistItems(input: unknown): TodoItem[] | undefined
