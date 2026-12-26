export interface DotsPairTarget {
  host: string
  port: number
}

export interface DotsPairRequest {
  id: string
  name: string
  address: string
  expiresAt: number
}

export const DOTS_PAIR = {
  request: '/v1/pairing/request',
  status: '/v1/pairing/status',
  pending: '/v1/pairing/pending',
  approve: '/v1/pairing/approve'
} as const
