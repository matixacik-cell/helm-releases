/**
 * Annotate in the built-in browser: what one annotation carries from the page
 * (main process) to the composer (renderer). Pure types, no imports.
 */
export interface Annotation {
  id: string
  chatId: string
  /** The page it was made on. */
  url: string
  /** Short chip text, e.g. "Header button · 'Book now'". */
  label: string
  /** What the user typed in the little comment box. */
  comment: string
  /** A CSS selector that matches only this element. */
  selector: string
  /** The element's outer HTML, trimmed. */
  html: string
  /** Its visible text, trimmed. */
  text: string
  /** Absolute path of a PNG crop of the element (missing if the capture failed). */
  imagePath?: string
}

/** The text and attachments a message with annotations sends to the brain. */
export function expandAnnotations(text: string, annotations: readonly Annotation[]): { text: string; attachments: string[] } {
  if (annotations.length === 0) return { text, attachments: [] }
  const blocks = annotations.map((a, i) => {
    const lines = [
      `${i + 1}. ${a.comment.trim() || '(no comment)'}`,
      `   Element: ${a.label}`,
      `   Page: ${a.url}`,
      `   CSS selector: ${a.selector}`
    ]
    if (a.text) lines.push(`   Visible text: "${a.text}"`)
    if (a.html) lines.push('   HTML:', '   ```html', ...a.html.split('\n').map((l) => `   ${l}`), '   ```')
    if (a.imagePath) lines.push(`   Screenshot of the element: ${a.imagePath.split(/[\\/]/).pop()} (attached)`)
    return lines.join('\n')
  })
  const head = annotations.length === 1 ? 'The user marked this element in the built-in browser:' : `The user marked ${annotations.length} elements in the built-in browser:`
  return {
    text: `${text}\n\n${head}\n${blocks.join('\n')}`.trim(),
    attachments: annotations.flatMap((a) => (a.imagePath ? [a.imagePath] : []))
  }
}
