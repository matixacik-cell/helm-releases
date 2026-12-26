/**
 * A file's small type glyph in cards and file rows. Settings > Appearance >
 * File icons: "Colored" tints it per type (code, page, style, picture...),
 * "Plain" keeps every file gray (styles.css, [data-file-icons='plain']).
 */
import { File, FileCode2, FileImage, FileJson, FileText, FileType, Palette, type LucideProps } from 'lucide-react'
import type { ComponentType } from 'react'
import { cx } from './cx'
import { hue } from '../../lib/hue'

const ext = (name: string) => (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase()

const KINDS: { exts: string[]; icon: ComponentType<LucideProps>; color: string }[] = [
  { exts: ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'swift', 'go', 'rs', 'rb', 'lua', 'luau', 'sh', 'c', 'cpp', 'h', 'java', 'kt'], icon: FileCode2, color: '#5ba4f7' },
  { exts: ['html', 'htm', 'vue', 'svelte'], icon: FileCode2, color: '#e7a74e' },
  { exts: ['css', 'scss', 'sass', 'less'], icon: Palette, color: '#a98bf2' },
  { exts: ['json', 'yml', 'yaml', 'toml', 'lock', 'env'], icon: FileJson, color: '#d9b44a' },
  { exts: ['md', 'mdx', 'txt', 'rtf'], icon: FileText, color: '#8fb8de' },
  { exts: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'heic'], icon: FileImage, color: '#7393ef' },
  { exts: ['ttf', 'otf', 'woff', 'woff2'], icon: FileType, color: '#ec7aa4' }
]

export function fileKind(name: string): { icon: ComponentType<LucideProps>; color: string } {
  const e = ext(name)
  return KINDS.find((k) => k.exts.includes(e)) ?? { icon: File, color: 'var(--color-fg3)' }
}

export function FileGlyph({ name, size = 14, className }: { name: string; size?: number; className?: string }) {
  const k = fileKind(name)
  const Icon = k.icon
  return (
    <span className={cx('inline-flex shrink-0', className)} data-file-glyph style={hue(k.color)} aria-hidden>
      <Icon size={size} strokeWidth={1.5} />
    </span>
  )
}
