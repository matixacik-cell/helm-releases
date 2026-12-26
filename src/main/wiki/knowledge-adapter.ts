/**
 * Repo Wiki -> knowledge search, behind one tiny interface.
 *
 * helm-knowledge (src/main/knowledge) owns the knowledge base engine and the
 * `knowledge_search` tool the chats get; `knowledgeAdapter()` publishes the
 * wiki's pages folder through its `syncFolder` (a base mirroring a folder of
 * markdown, attached to the workspace). The wiki never builds its own index and is
 * never dumped into a chat's context: chats look things up only through the
 * knowledge search tool (Citation on), which keeps them lean.
 */

export interface WikiKnowledgeInput {
  /** Stable id of the wiki (folder name under ~/Helm/Wiki). Use it as the knowledge base id. */
  wikiId: string
  /** "Repo Wiki: <project name>". */
  title: string
  /** The workspace the knowledge base is attached to (its chats can search it). */
  workspaceDir: string
  /** Folder of markdown pages (one file per page). */
  pagesDir: string
  pages: { id: string; title: string; file: string }[]
}

export interface WikiKnowledge {
  /** Create or refresh the knowledge base from the pages folder and attach it to the workspace. */
  publish(input: WikiKnowledgeInput): Promise<{ indexed: boolean }>
  /** Detach + delete it (Citation turned off, or the wiki is regenerated from scratch). */
  unpublish(input: { wikiId: string; workspaceDir: string }): Promise<void>
}

/** The two calls the adapter needs from helm-knowledge (`HelmKnowledge` in src/main/knowledge). */
export interface KnowledgeFolders {
  syncFolder(o: { id: string; name: string; dir: string; workspaceDir?: string; icon?: 'book' }): Promise<{ sources: { error?: string }[] }>
  removeFolder(id: string): Promise<void> | void
}

/** The knowledge base id of a wiki (wiki ids are `<name>-<hash>`, so this stays a valid base id). */
export const wikiBaseId = (wikiId: string): string => `wiki-${wikiId}`

/**
 * The real adapter: the wiki's pages folder becomes a knowledge base
 * ("Repo Wiki: <project>", id `wiki-<wikiId>`) attached to the workspace, so
 * that workspace's chats find the pages with knowledge_search and cite them.
 */
export function knowledgeAdapter(k: KnowledgeFolders): WikiKnowledge {
  return {
    async publish(input) {
      const info = await k.syncFolder({ id: wikiBaseId(input.wikiId), name: input.title, dir: input.pagesDir, workspaceDir: input.workspaceDir, icon: 'book' })
      return { indexed: info.sources.some((s) => !s.error) }
    },
    async unpublish(input) {
      await k.removeFolder(wikiBaseId(input.wikiId))
    }
  }
}
