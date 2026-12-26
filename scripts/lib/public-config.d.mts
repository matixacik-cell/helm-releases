export const PUBLIC_CONFIG_NAME: string
export const PUBLIC_CONFIG_PATH: RegExp
export function isPublishableKey(key: string): boolean
export function publicClientConfig(env: Record<string, string | undefined>): { url: string; key: string }
