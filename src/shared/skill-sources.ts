/**
 * WHERE THE SKILL MARKET'S SKILLS COME FROM. Edit this list to change what Skills > Browse shows.
 *
 * Each source is one public GitHub repo. Helm reads it with no key (one tarball per repo per day),
 * finds every folder with a SKILL.md under `folders`, and leaves out anything under `skip`.
 *
 *   repo      "owner/name" on GitHub
 *   by        who made it, as people know them (shown on every card)
 *   shelf     'anthropic' = the "From Anthropic" shelf, 'picked' = "Picked for Helm"
 *   trusted   true = installed skills from here update by themselves (with a "what changed" note);
 *             false = they show an Update button instead
 *   folders   where the skills live in that repo (start of the path); missing = anywhere
 *   skip      folders to leave out (start of the path)
 *
 * After an edit: `npm test` (skill-market.test.ts checks this file), then a Helm build.
 */
import type { SkillSource } from './skill-market'

export const SKILL_SOURCES: readonly SkillSource[] = [
  { repo: 'anthropics/skills', by: 'Anthropic', shelf: 'anthropic', trusted: true, folders: ['skills/'] },
  { repo: 'mattpocock/skills', by: 'Matt Pocock', shelf: 'picked', trusted: true, folders: ['skills/'], skip: ['skills/in-progress/', 'skills/engineering/setup-matt-pocock-skills'] },
  { repo: 'Leonxlnx/taste-skill', by: 'Leonxlnx', shelf: 'picked', trusted: true, folders: ['skills/'] },
  { repo: 'nextlevelbuilder/ui-ux-pro-max-skill', by: 'Next Level Builder', shelf: 'picked', trusted: true, folders: ['.claude/skills/'] }
]

/**
 * Market folders that ARE one of Helm's built-in skills (skills/SOURCES.md). Browse shows them as
 * "Built into Helm" instead of offering a second copy. Key: "owner/repo/folder", value: the built-in's name.
 */
export const BUILT_IN_UPSTREAMS: Readonly<Record<string, string>> = {
  'anthropics/skills/skills/frontend-design': 'design',
  'anthropics/skills/skills/pdf': 'pdf',
  'anthropics/skills/skills/docx': 'word',
  'anthropics/skills/skills/xlsx': 'excel',
  'anthropics/skills/skills/pptx': 'powerpoint',
  'mattpocock/skills/skills/productivity/grilling': 'grill-me',
  'mattpocock/skills/skills/productivity/grill-me': 'grill-me',
  'mattpocock/skills/skills/engineering/diagnosing-bugs': 'diagnosing-bugs',
  'Leonxlnx/taste-skill/skills/taste-skill': 'taste'
}

/** "Try typing" on the install card, by skill name. Missing = a plain "/name, then what you want". */
export const SKILL_EXAMPLES: Readonly<Record<string, string>> = {
  'algorithmic-art': 'Make a generative art piece of slow ocean waves I can save as a picture',
  'brand-guidelines': 'Restyle this slide deck in Anthropic’s brand colours and type',
  'canvas-design': 'Design a poster for a Saturday bake sale as a PNG',
  'claude-api': 'Add a Claude chat box to this app',
  'doc-coauthoring': 'Help me write a one-page plan for the new booking system',
  'internal-comms': 'Write this week’s team update from these notes',
  'mcp-builder': 'Build an MCP server that reads my store’s orders',
  'skill-creator': 'Turn how I write client emails into a skill',
  'slack-gif-creator': 'Make a small celebration GIF for our Slack',
  'theme-factory': 'Give this report a warm, calm colour theme',
  'web-artifacts-builder': 'Build a small interactive budget calculator page',
  'webapp-testing': 'Open my site on localhost:3000 and check the sign-up form works',
  'ui-ux-pro-max': 'Pick a colour palette and fonts for a dentist’s booking app',
  'design-system': 'Set up design tokens for this app: colours, spacing, type',
  'ui-styling': 'Make the settings page look cleaner with shadcn components',
  'banner-design': 'Design a banner for our summer sale, 1200 by 400',
  brand: 'Write brand guidelines for my coffee shop',
  slides: 'Make a 6-slide pitch for the new menu',
  tdd: 'Add a discount code to checkout, test first',
  'code-review': 'Review the changes on this branch',
  pr: 'Open a pull request for what I just changed',
  handoff: 'Write a handoff so I can pick this up tomorrow',
  teach: 'Teach me how this project’s login works',
  triage: 'Go through the open issues and sort them',
  'to-spec': 'Turn our chat about the booking page into a spec',
  'to-tickets': 'Split this spec into small tickets',
  prototype: 'Make a quick prototype of the new onboarding screen',
  research: 'Find out which payment provider fits a small shop best',
  'domain-modeling': 'Help me name the pieces of this booking system',
  'git-guardrails-claude-code': 'Stop the AI from running dangerous git commands here'
}

/**
 * FEATURED: the list at the top of Skills (by skill name). Shown in this order; a name that is not in the
 * market (or is built in) is skipped.
 */
export const FEATURED_SKILLS: readonly string[] = ['ui-ux-pro-max', 'canvas-design', 'webapp-testing', 'tdd', 'skill-creator', 'doc-coauthoring']

/** The category chips under "All skills" (after All and Featured), with the skills in each, by name. */
export const SKILL_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  Design: ['ui-ux-pro-max', 'design-system', 'ui-styling', 'banner-design', 'brand', 'slides', 'canvas-design', 'algorithmic-art', 'theme-factory', 'brand-guidelines', 'frontend-design', 'design-taste-frontend'],
  Writing: ['doc-coauthoring', 'internal-comms', 'writing-for-agents', 'handoff', 'to-spec', 'brand'],
  Coding: ['tdd', 'code-review', 'pr', 'implement', 'implement-spec', 'prototype', 'codebase-design', 'improve-codebase-architecture', 'domain-modeling', 'webapp-testing', 'web-artifacts-builder', 'mcp-builder', 'claude-api', 'git-guardrails-claude-code', 'setup-pre-commit', 'diagnosing-bugs', 'triage'],
  Documents: ['pdf', 'docx', 'xlsx', 'pptx', 'doc-coauthoring', 'slides'],
  Productivity: ['skill-creator', 'handoff', 'teach', 'research', 'to-tickets', 'to-questionnaire', 'wayfinder', 'retro', 'slack-gif-creator', 'grill-me', 'grilling']
}

/**
 * Who publishes, by GitHub owner: 'company' shows the company's logo as the skill's tile, 'person' shows
 * GitHub's logo. Owners not listed here are looked up once on GitHub (Organization = company, User = person).
 */
export const PUBLISHER_KINDS: Readonly<Record<string, 'company' | 'person'>> = {
  anthropics: 'company',
  nextlevelbuilder: 'company',
  mattpocock: 'person',
  leonxlnx: 'person'
}
