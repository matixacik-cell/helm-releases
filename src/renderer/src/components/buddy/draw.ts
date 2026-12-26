import type { BuddyPack } from '@shared/buddy'

const SVG = 'http://www.w3.org/2000/svg'
// Allow-lists: what is not named here does not reach the page. No links, scripts, handlers, images or foreign content.
const SHAPES = new Set(['g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'])
const ATTRIBUTES = new Set([
  'class', 'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'points', 'transform',
  'fill', 'fill-rule', 'fill-opacity', 'opacity', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'stroke-dasharray', 'stroke-opacity'
])
const PAINT = /^(fill|stroke|opacity)/
// Motion only, and only the kind the compositor can run without layout.
const MOTION = /^(transform(-origin|-box)?|translate|rotate|scale|opacity|animation(-[a-z-]+)?)$/
const LOADS = /url|src\s*\(|image|@import|\\|<|expression/i

function motionOf(style: CSSStyleDeclaration): string {
  return Array.from(style)
    .map((name) => [name, style.getPropertyValue(name)] as const)
    .filter(([name, value]) => value && !LOADS.test(value) && (MOTION.test(name) || (name === 'filter' && /^brightness\([\d.]+\)$/.test(value))))
    .map(([name, value]) => `${name}:${value}`)
    .join(';')
}

/** The pack's CSS, read by the browser's own parser into a sheet no page uses, then written afresh. */
function motionCss(source: string): string {
  if (LOADS.test(source)) return ''
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(source)
  return Array.from(sheet.cssRules).map((rule) => {
    if ('selectorText' in rule) return `${rule.selectorText}{${motionOf((rule as CSSStyleRule).style)}}`
    if (!rule.cssText.startsWith('@keyframes ') || !('name' in rule) || !/^[\w-]+$/.test(String(rule.name))) return ''
    const steps = Array.from((rule as CSSKeyframesRule).cssRules) as CSSKeyframeRule[]
    return `@keyframes ${rule.name}{${steps.map((s) => `${s.keyText}{${motionOf(s.style)}}`).join('')}}`
  }).join('\n')
}

export interface DrawnPose {
  /** The whole drawing, one CSS px per drawing unit. The states are classes on it. */
  stage: HTMLElement
  css: string
  /** The drawing's own area: x, y, width, height. */
  view: [number, number, number, number]
}

/**
 * One pose as a picture: only plain shapes and motion are copied over, and the pack's colours become the theme's.
 * A group with a class and no transform of its own becomes a box with its own layer: Chromium moves a box on the
 * compositor, but redraws an SVG group for every frame.
 */
export function drawPose(pack: BuddyPack, pose: string): DrawnPose | null {
  const source = pack.poses[pose]
  if (!source || /<!DOCTYPE|<!ENTITY/i.test(source)) return null
  const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement
  if (root.namespaceURI !== SVG || root.localName !== 'svg') return null
  const view = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number) as DrawnPose['view']
  if (view.length !== 4 || !view.every(Number.isFinite) || view[2] <= 0 || view[3] <= 0) return null
  let css = ''
  const allowed = (from: Element) => Array.from(from.attributes).filter(({ name, value }) => ATTRIBUTES.has(name) && !LOADS.test(value)).map(({ name, value }) => {
    const role = name === 'fill' || name === 'stroke' ? pack.colors[value.trim().toLowerCase()] : undefined
    return [name, role ? `var(--buddy-${role})` : value] as const
  })
  const copy = (from: Element): Element => {
    const to = document.createElementNS(SVG, from.localName)
    for (const [name, value] of allowed(from)) to.setAttribute(name, value)
    for (const child of drawable(from)) to.append(copy(child))
    return to
  }
  const drawable = (from: Element) => Array.from(from.children).filter((child) => {
    if (child.namespaceURI === SVG && child.localName === 'style') css += motionCss(child.textContent ?? '') + '\n'
    return child.namespaceURI === SVG && SHAPES.has(child.localName)
  })
  const box = (from: Element): HTMLElement => {
    const to = document.createElement('div')
    to.className = from.getAttribute('class') ?? ''
    // Fill and stroke are inherited, through a box as well.
    for (const [name, value] of allowed(from)) if (PAINT.test(name)) to.style.setProperty(name, value)
    let flat: Element | null = null
    for (const child of drawable(from)) {
      if (child.localName === 'g' && child.hasAttribute('class') && !child.hasAttribute('transform')) {
        to.append(box(child))
        flat = null
        continue
      }
      if (!flat) {
        flat = document.createElementNS(SVG, 'svg')
        flat.setAttribute('viewBox', view.join(' '))
        to.append(flat)
      }
      flat.append(copy(child))
    }
    return to
  }
  const stage = box(root)
  stage.className = ''
  return { stage, css, view }
}
