/**
 * Which Repo Wiki page to show first when the wiki opens (screenshots, links
 * into one page). The wiki itself opens through the feature registry: route
 * key `wiki` with a workspace (`useOpenPage()('wiki', { projectId })`).
 */
let firstPage: string | null = null

export function setFirstWikiPage(pageId: string | null): void {
  firstPage = pageId
}

/** Taken once by the page. */
export function takeFirstPage(): string | null {
  const p = firstPage
  firstPage = null
  return p
}
