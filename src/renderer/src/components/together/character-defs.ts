/**
 * The characters' shading: every gradient once, in one hidden SVG, shared by id (static, no
 * filters, nothing animates). Soft rubber-toy volume: a body gradient built from the body color
 * and lit from the top-left, a big gentle highlight, a pillow swell, a faint rim on the shadow
 * side, a contact shadow, and eyes that are slightly lighter at the top.
 * Allowed: 3D avatar shading (the only gradients in Helm's UI besides the accent word).
 */
import { AVATAR_COLOR_IDS, AVATAR_EYE, AVATAR_PALETTE, type AvatarColorId } from '@shared/avatar'

const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)

function mix(hex: string, target: string, amount: number): string {
  const out = [0, 1, 2].map((i) => Math.round(channel(hex, i) + (channel(target, i) - channel(hex, i)) * amount))
  return `#${out.map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

export const bodyFill = (color: AvatarColorId): string => `url(#char-body-${color})`
export const CHAR_HIGHLIGHT = 'url(#char-highlight)'
export const CHAR_PILLOW = 'url(#char-pillow)'
export const CHAR_RIM = 'url(#char-rim)'
export const CHAR_SHADOW = 'url(#char-shadow)'
export const CHAR_EYE = 'url(#char-eye)'

const stop = (offset: number, color: string, opacity = 1) => `<stop offset="${offset}" stop-color="${color}" stop-opacity="${opacity}"/>`

function defs(): string {
  const bodies = AVATAR_COLOR_IDS.map((id) => {
    const c = AVATAR_PALETTE[id]
    // White must stay white in the light, and still turn away from it.
    const light = id === 'white' ? '#ffffff' : mix(c, '#ffffff', 0.26)
    const dark = id === 'white' ? '#c6c9d2' : mix(c, '#0a0d18', 0.38)
    return `<radialGradient id="char-body-${id}" gradientUnits="userSpaceOnUse" cx="36" cy="28" r="92">${stop(0, light)}${stop(0.42, c)}${stop(1, dark)}</radialGradient>`
  }).join('')
  return (
    bodies +
    `<radialGradient id="char-highlight">${stop(0, '#ffffff', 0.62)}${stop(0.55, '#ffffff', 0.18)}${stop(1, '#ffffff', 0)}</radialGradient>` +
    `<radialGradient id="char-pillow" cx="0.42" cy="0.38" r="0.62">${stop(0, '#ffffff', 0.2)}${stop(0.7, '#ffffff', 0.07)}${stop(1, '#ffffff', 0)}</radialGradient>` +
    `<linearGradient id="char-rim" gradientUnits="userSpaceOnUse" x1="24" y1="24" x2="84" y2="86">${stop(0.5, '#ffffff', 0)}${stop(1, '#ffffff', 0.2)}</linearGradient>` +
    `<radialGradient id="char-shadow">${stop(0, '#000000', 0.34)}${stop(0.6, '#000000', 0.13)}${stop(1, '#000000', 0)}</radialGradient>` +
    `<linearGradient id="char-eye" x1="0" y1="0" x2="0" y2="1">${stop(0, mix(AVATAR_EYE, '#ffffff', 0.2))}${stop(0.45, AVATAR_EYE)}${stop(1, mix(AVATAR_EYE, '#000000', 0.32))}</linearGradient>`
  )
}

let ready = false

/** One hidden SVG for the whole window (called on render; only the first call does anything). */
export function ensureCharacterDefs(): void {
  if (ready || typeof document === 'undefined') return
  ready = true
  const holder = document.createElement('div')
  holder.setAttribute('aria-hidden', 'true')
  holder.dataset.characterDefs = ''
  holder.style.position = 'absolute'
  holder.style.width = '0'
  holder.style.height = '0'
  holder.style.overflow = 'hidden'
  holder.innerHTML = `<svg width="0" height="0" focusable="false"><defs>${defs()}</defs></svg>`
  document.body.appendChild(holder)
}
