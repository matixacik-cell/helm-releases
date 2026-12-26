/** Folder-friendly slug of a task title (same rule as main's checkpoints.slugify). */
export function slugifyTitle(title: string): string {
  const words = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 5)
  return words.join('-').slice(0, 40).replace(/-+$/, '') || 'chat'
}
