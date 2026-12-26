import { REPLY_BLOCK_LIMIT } from '@shared/reply-preview'
import { sheetTitle } from './spec'

const SHAPES = new Set('svg title desc g defs path rect circle ellipse line polyline polygon text tspan use symbol clipPath mask marker pattern linearGradient radialGradient stop filter feGaussianBlur feOffset feColorMatrix feBlend feMerge feMergeNode feComposite feFlood'.split(' '))

/** Keep diagrams portable when downloaded, too. SVG previews are images, with no executable DOM. */
export function parseSvg(source: string): { title: string; svg: string } | null {
  if (source.length > REPLY_BLOCK_LIMIT || /<!DOCTYPE|<!ENTITY/i.test(source)) return null
  const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement
  if (root.localName !== 'svg' || (root.namespaceURI && root.namespaceURI !== 'http://www.w3.org/2000/svg')) return null
  for (const node of [root, ...Array.from(root.querySelectorAll('*'))]) {
    if (!SHAPES.has(node.localName)) {
      node.remove()
      continue
    }
    for (const attr of Array.from(node.attributes)) {
      const value = attr.value.trim()
      if (attr.localName.toLowerCase().startsWith('on') || attr.localName === 'style' || attr.localName === 'base' ||
          (attr.localName === 'href' && !value.startsWith('#')) ||
          (/url\s*\(/i.test(value) && !/^url\(#[\w.-]+\)$/i.test(value))) node.removeAttributeNode(attr)
    }
  }
  if (!root.namespaceURI) root.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  const title = sheetTitle(root.querySelector('title')?.textContent, 'Drawing')
  return { title, svg: new XMLSerializer().serializeToString(root) }
}
