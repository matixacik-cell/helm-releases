/** The folder picker's search: what was typed, anywhere in a folder's name or its path, in any case. */
export function filterFolders<T extends { name: string; path: string }>(folders: readonly T[], query: string): T[] {
  const words = query.trim().toLocaleLowerCase()
  return words ? folders.filter((f) => f.name.toLocaleLowerCase().includes(words) || f.path.toLocaleLowerCase().includes(words)) : [...folders]
}

/** The row the arrow keys go to next, round and round; -1 = no row is lit yet. */
export function stepRow(active: number, count: number, by: 1 | -1): number {
  if (count === 0) return -1
  if (active < 0) return by === 1 ? 0 : count - 1
  return (active + by + count) % count
}
