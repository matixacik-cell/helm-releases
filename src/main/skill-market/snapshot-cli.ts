/**
 * Builds the skill-market list shipped inside Helm (shown at once on first open). Run by
 * scripts/skill-market-snapshot.mjs at package time; the same code as the app, so the list matches.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SkillSource } from '@shared/skill-market'
import { SKILL_SOURCES } from '@shared/skill-sources'
import { githubEndpoints, useToken } from './github'
import { SkillMarket, type CatalogFile } from './service'

export async function buildSnapshot(o: { sources?: readonly SkillSource[]; env?: Record<string, string | undefined>; token?: string } = {}): Promise<CatalogFile> {
  useToken(o.token)
  const scratch = mkdtempSync(join(tmpdir(), 'helm-skill-snapshot-'))
  try {
    const m = new SkillMarket({ skillsDir: join(scratch, 'Skills'), cacheDir: join(scratch, 'cache'), sources: o.sources ?? SKILL_SOURCES, github: githubEndpoints(o.env ?? process.env), takenNames: () => [] })
    return await m.buildSnapshot()
  } finally {
    useToken(undefined)
    rmSync(scratch, { recursive: true, force: true })
  }
}
