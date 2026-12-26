/**
 * Which chat is being dragged from the sidebar. While a drag is over a target the browser only
 * shows the drag's types, its data stays unreadable until the drop, so the split preview asks here.
 */
let dragged: string | null = null

export const setDraggedChat = (chatId: string | null): void => {
  dragged = chatId
}

export const draggedChat = (): string | null => dragged
