export function writeArchive(dir: string, file: string): number
export function readArchive(file: string): { name: string; mode: number; data: Buffer }[]
