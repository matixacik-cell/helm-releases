/** Line icons for knowledge bases and their sources (Lucide, thin strokes). */
import {
  BookOpen,
  Briefcase,
  Code,
  CodeXml,
  FileBadge,
  FileCode,
  FilePen,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  Folder,
  Globe,
  GraduationCap,
  Hash,
  Image,
  Library,
  NotebookPen,
  Presentation,
  Sheet,
  StickyNote,
  type LucideIcon
} from 'lucide-react'
import type { KnowledgeIcon, SourceKind } from '@shared/knowledge'

export const BASE_ICONS: Record<KnowledgeIcon, LucideIcon> = {
  book: BookOpen,
  library: Library,
  'file-text': FileText,
  folder: Folder,
  globe: Globe,
  code: Code,
  notebook: NotebookPen,
  graduation: GraduationCap,
  briefcase: Briefcase,
  flask: FlaskConical
}

export function BaseIcon({ icon, size = 16, className }: { icon: KnowledgeIcon; size?: number; className?: string }) {
  const I = BASE_ICONS[icon] ?? BookOpen
  return <I size={size} strokeWidth={1.5} className={className} />
}

/** One icon per kind of source (no two kinds share one). */
const SOURCE_ICONS: Record<SourceKind, LucideIcon> = {
  markdown: Hash,
  text: FileText,
  csv: FileSpreadsheet,
  xlsx: Sheet,
  code: FileCode,
  html: CodeXml,
  web: Globe,
  pdf: FileBadge,
  docx: FilePen,
  pptx: Presentation,
  image: Image,
  note: StickyNote
}

export function SourceIcon({ kind, size = 14, className }: { kind: SourceKind; size?: number; className?: string }) {
  const I = SOURCE_ICONS[kind] ?? FileText
  return <I size={size} strokeWidth={1.5} className={className} />
}

/** "PDF", "Word", "Web page"... */
export const KIND_LABEL: Record<SourceKind, string> = {
  markdown: 'Markdown',
  text: 'Text',
  csv: 'CSV',
  xlsx: 'Excel',
  code: 'Code',
  html: 'HTML',
  web: 'Web page',
  pdf: 'PDF',
  docx: 'Word',
  pptx: 'PowerPoint',
  image: 'Image',
  note: 'Note'
}
