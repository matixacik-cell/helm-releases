/** Who published a skill: its GitHub owner (the tile shows their logo, see icons.ts `tileFor`). */
export const ownerOf = (repo: string): string => repo.split('/')[0] ?? ''
