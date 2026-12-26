export interface ListedEntry {
  path: string
  abs?: string | null
  asar?: string
  inner?: string
}
export interface SecretValue {
  value: string
  label: string
  allowIn?: RegExp
}
export const PERSONAL: string[]
export function secretValues(opts?: { envFiles?: string[] }): SecretValue[]
export function listTree(dir: string): ListedEntry[]
export function checkListing(entries: ListedEntry[], opts?: { secrets?: SecretValue[]; personal?: string[]; maxBytes?: number }): { problems: string[] }
export function checkPublicConfig(entries: ListedEntry[]): { problems: string[] }
export function checkNativeTools(file: string, platform: string, opts?: { run?: (cmd: string, args: string[]) => string; present?: (path: string) => boolean }): { problems: string[] }
